import { env, exports } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import control from '../../../control/src/index'
import { type BackendHealth, type DeploymentHealth, workerHealth } from '../../../contracts/health'
import { KEPT_MS, notesOn } from '../src/health'
import { type Env, ENTRYPOINTS, handle, routeOf } from '../src/index'

const BASE = 'https://viz.bitcru.sh'
const call = (path: string, init?: RequestInit) => exports.default.fetch(new Request(`${BASE}${path}`, init))

interface Echo {
  backend: string
  method: string
  url: string
  headers: Record<string, string>
  bodyBytes: number
  bodySha256: string
}

const sha256 = async (b: Uint8Array<ArrayBuffer>): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', b))].map((x) => x.toString(16).padStart(2, '0')).join('')

describe('routing', () => {
  const table: [string, string][] = [
    ['/api/v1/write', 'ingest'],
    ['/api/v1/push', 'ingest'],
    ['/v1/metrics', 'ingest'],
    ['/api/v1/query', 'query'],
    ['/api/v1/query_range', 'query'],
    ['/api/v1/labels', 'query'],
    ['/api/v1/label/job/values', 'query'],
    ['/api/v1/label/a%2Fb/values', 'query'],
    ['/api/v1/series', 'query'],
    ['/api/v1/metadata', 'query'],
    ['/api/v1/status/buildinfo', 'query'],
    ['/api/v1/plan', 'query'],
    ['/api/v1/control', 'control'],
    ['/api/v1/control/keys', 'control'],
    ['/api/v1/control/dashboards/d1/revisions/3', 'control'],
    ['/api/v1/rules', 'ruler'],
    ['/api/v1/alerts', 'ruler'],
    ['/api/v1/monitors', 'ruler'],
    ['/api/v1/monitors/mon_0123456789abcdef', 'ruler'],
    ['/api/v1/monitors/mon_0123456789abcdef/acknowledge', 'ruler'],
    ['/api/v1/monitors/notifier', 'ruler'],
    ['/api/v1/monitors/groups/payments', 'ruler'],
    ['/mcp', 'mcp'],
    ['/api/v1/agent', 'mcp'],
    ['/api/v1/agent/tools/validate_query', 'mcp'],
    ['/api/v1/agent/resources/read', 'mcp'],
    // OAuth for MCP clients: the resource's metadata to mcp, the authorization server to control
    ['/.well-known/oauth-protected-resource', 'mcp'],
    ['/.well-known/oauth-protected-resource/mcp', 'mcp'],
    ['/.well-known/oauth-authorization-server', 'control'],
    ['/oauth/register', 'control'],
    ['/oauth/authorize', 'control'],
    ['/oauth/token', 'control'],
    ['/oauth/revoke', 'control'],
    // Traces and logs (stage 3): OTLP/HTTP traces and logs and Loki push to ingest; Tempo's and
    // Loki's read paths to query. Each backend answers 404 for them while its flag is off.
    ['/v1/traces', 'ingest'],
    ['/v1/logs', 'ingest'],
    ['/loki/api/v1/push', 'ingest'],
    ['/api/traces/0123456789abcdef0123456789abcdef', 'query'],
    ['/api/traces/abc', 'query'],
    ['/api/v2/traces/0123456789abcdef0123456789abcdef', 'query'],
    ['/api/search', 'query'],
    ['/api/search/tags', 'query'],
    ['/api/v2/search/tags', 'query'],
    ['/api/search/tag/service.name/values', 'query'],
    ['/api/v2/search/tag/resource.service.name/values', 'query'],
    ['/api/v2/search/tag/span.http%2Froute/values', 'query'],
    ['/api/metrics/query_range', 'query'],
    ['/api/metrics/query', 'query'],
    // Tempo's echo (D62; query review m-4): a Grafana Tempo data source's check. viz-query answers `echo`, behind the key.
    ['/api/echo', 'query'],
    ['/loki/api/v1/query', 'query'],
    ['/loki/api/v1/query_range', 'query'],
    ['/loki/api/v1/labels', 'query'],
    ['/loki/api/v1/label/service_name/values', 'query'],
    ['/loki/api/v1/label/a%2Fb/values', 'query'],
    ['/loki/api/v1/series', 'query'],
  ]

  it.each(table)('%s goes to %s, with x-viz-route', async (path, backend) => {
    const res = await call(`${path}?a=1&b=two`, { method: 'POST', body: 'x' })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-viz-route')).toBe(backend)
    expect(res.headers.get('x-fake-backend')).toBe(backend)
    const seen = (await res.json()) as Echo
    expect(seen.backend).toBe(backend)
    // The backend sees the public URL, path and query string untouched.
    expect(seen.url).toBe(`${BASE}${path}?a=1&b=two`)
  })

  const notFound = [
    '/', '/index.html', '/api', '/api/v1', '/api/v1/query_exemplars', '/api/v1/write/', '/api/v1/controls', '/api/v1/label', '/healthz/x', '/app', '/api/v1/plan/', '/api/v1/planx', '/api/v1/plans',
    // near misses of the trace and log paths: exact paths, one segment per path parameter
    '/v1/traces/', '/v1/tracesx', '/v1/trace', '/v1/logs/', '/v1/logsx', '/v1/log', '/v1', '/loki/api/v1/push/', '/loki/api/v1/pushx', '/otlp/v1/logs', '/api/prom/push',
    '/api/traces', '/api/traces/', '/api/traces/abc/x', '/api/v2/traces', '/api/v2/traces/', '/api/v3/traces/abc', '/api/tracesx/abc', '/api/v1/traces/abc', '/querier/api/traces/abc',
    '/api/search/', '/api/searchx', '/api/v2/search', '/api/search/tagsx', '/api/search/tag', '/api/search/tag/x', '/api/search/tag//values', '/api/search/tag/x/valuesx', '/api/search/tag/x/y/values', '/api/v3/search/tags',
    '/api/metrics', '/api/metrics/', '/api/metrics/query_rangex', '/api/metrics/queryx', '/api/echo/', '/api/echox', '/api/echo/x', '/api/v2/echo', '/api/status/buildinfo', '/api/overrides',
    '/loki', '/loki/api/v1', '/loki/api/v1/', '/loki/api/v1/queryx', '/loki/api/v1/query_range/', '/loki/api/v1/labelsx', '/loki/api/v1/label', '/loki/api/v1/label/', '/loki/api/v1/label//values', '/loki/api/v1/label/x',
    '/loki/api/v1/label/x/values/y', '/loki/api/v1/seriesx', '/loki/api/v1/tail', '/loki/api/v1/index/stats', '/loki/api/v1/index/volume', '/loki/api/v1/patterns', '/loki/api/v1/detected_fields',
    '/loki/api/v1/rules', '/loki/api/v1/delete', '/loki/api/v1/format_query', '/loki/api/v1/status/buildinfo', '/api/prom/query', '/api/prom/label',
    // near misses of the ruler's and mcp's prefixes
    '/api/v1/monitorsx', '/api/v1/monitor', '/api/v1/rules/x', '/api/v1/alerts/x', '/api/v1/rulesx', '/mcpx', '/mcp/', '/mcp/x', '/api/v1/agents', '/api/v1/agentx', '/api/v2/alerts',
    // near misses of the OAuth paths: exact paths only, and no OpenID Connect discovery (not offered)
    '/oauth', '/oauth/', '/oauth/x', '/oauth/token/', '/oauth/authorizex', '/.well-known', '/.well-known/openid-configuration', '/.well-known/oauth-authorization-server/x',
    '/.well-known/oauth-protected-resource/x', '/.well-known/oauth-protected-resource/mcp/x', '/.well-known/oauth-protected-resourcex',
  ]
  it.each(notFound)('%s is a JSON 404 listing the entry points, not a page', async (path) => {
    // `/` is the web app's document where a version serves the app (D74; app.test.ts). Without the
    // app it is the 404 it always was: this table is the gateway with no VIZ_APP.
    const res = await handle(new Request(`${BASE}${path}`), { ...(env as unknown as Env), VIZ_APP: undefined })
    expect(res.status).toBe(404)
    expect(res.headers.get('x-viz-route')).toBe('gateway')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Content-Type')).toMatch(/^application\/json/)
    expect(res.headers.get('x-fake-backend')).toBeNull()
    const body = (await res.json()) as { entrypoints: typeof ENTRYPOINTS }
    expect(body.entrypoints).toEqual(ENTRYPOINTS)
  })

  it('with the web app served (D74), every path of that table but the app\'s own documents is still the JSON 404', async () => {
    const documents = new Set((JSON.parse(env.VIZ_APP!) as { documents: string[] }).documents)
    expect(documents.has('/')).toBe(true)
    for (const path of notFound.filter((p) => !documents.has(p))) {
      const res = await call(path)
      expect(res.status, path).toBe(404)
      expect(res.headers.get('x-viz-route'), path).toBe('gateway')
      expect(res.headers.get('Content-Type'), path).toMatch(/^application\/json/)
      expect(((await res.json()) as { entrypoints: typeof ENTRYPOINTS }).entrypoints, path).toEqual(ENTRYPOINTS)
    }
  })

  it('GET /api/echo (a Grafana Tempo data source\'s check) reaches viz-query with its key, exactly as sent', async () => {
    const res = await call('/api/echo', { headers: { Authorization: 'Bearer viz_k_test.secret' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('x-viz-route')).toBe('query')
    const seen = (await res.json()) as Echo
    expect([seen.backend, seen.method, seen.url, seen.headers.authorization]).toEqual(['query', 'GET', `${BASE}/api/echo`, 'Bearer viz_k_test.secret'])
  })

  it('routeOf agrees with the table and never routes an unknown path', () => {
    for (const [path, backend] of table) expect(routeOf(path.split('?')[0]!)).toBe(backend)
    for (const path of notFound) expect(routeOf(path)).toBeNull()
    expect(routeOf('/healthz')).toBe('health')
    expect(routeOf('/api/v1/bootstrap')).toBe('bootstrap')
  })
})

describe('transparency', () => {
  it('passes method, headers and body through byte for byte', async () => {
    const body = new Uint8Array(3 * 1024 * 1024 + 17)
    for (let i = 0; i < body.length; i++) body[i] = (i * 31 + 7) & 0xff
    const res = await call('/api/v1/write', {
      method: 'POST',
      body,
      headers: {
        Authorization: 'Bearer viz_abc_secretsecret',
        'Content-Encoding': 'snappy',
        'Content-Type': 'application/x-protobuf',
        'X-Prometheus-Remote-Write-Version': '0.1.0',
        'X-Custom': 'kept',
      },
    })
    const seen = (await res.json()) as Echo
    expect(seen.method).toBe('POST')
    expect(seen.bodyBytes).toBe(body.length)
    expect(seen.bodySha256).toBe(await sha256(body))
    expect(seen.headers['authorization']).toBe('Bearer viz_abc_secretsecret')
    expect(seen.headers['content-encoding']).toBe('snappy')
    expect(seen.headers['content-type']).toBe('application/x-protobuf')
    expect(seen.headers['x-prometheus-remote-write-version']).toBe('0.1.0')
    expect(seen.headers['x-custom']).toBe('kept')
  })

  it('streams a request body that is still being written', async () => {
    const ts = new TransformStream<Uint8Array, Uint8Array>()
    const w = ts.writable.getWriter()
    const parts = [new TextEncoder().encode('part-one;'), new TextEncoder().encode('part-two')]
    void (async () => {
      for (const p of parts) {
        await w.write(p)
        await new Promise((r) => setTimeout(r, 50))
      }
      await w.close()
    })()
    const res = await call('/v1/metrics', { method: 'POST', body: ts.readable, duplex: 'half' } as RequestInit)
    const seen = (await res.json()) as Echo
    expect(seen.bodyBytes).toBe(17)
    expect(seen.bodySha256).toBe(await sha256(new TextEncoder().encode('part-one;part-two')))
  })

  it.each([200, 201, 204, 400, 401, 404, 413, 415, 422, 429, 500, 503])('keeps status %i, its status text and every header', async (code) => {
    const res = await call(`/api/v1/status/__fake/status?code=${code}`)
    expect(res.status).toBe(code)
    expect(res.statusText).toBe(`Fake ${code}`)
    expect(res.headers.get('Retry-After')).toBe('7')
    expect(res.headers.get('WWW-Authenticate')).toBe('Bearer realm="viz"')
    expect(res.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/'])
    expect(res.headers.get('x-viz-route')).toBe('query')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff') // the gateway's: the fake service does not send it
    if (code !== 204) expect(await res.text()).toBe(`status ${code}`)
  })

  it('streams the response: the first chunk arrives before the backend has finished', async () => {
    const start = Date.now()
    const res = await call('/api/v1/control/__fake/stream')
    expect(res.headers.get('x-viz-route')).toBe('control')
    const reader = res.body!.getReader()
    const first = await reader.read()
    const firstAt = Date.now() - start
    expect(new TextDecoder().decode(first.value)).toBe('first;')
    // The backend waits 600 ms before its second chunk; a buffering gateway would hold the first.
    expect(firstAt).toBeLessThan(450)
    let rest = ''
    for (;;) {
      const r = await reader.read()
      if (r.done) break
      rest += new TextDecoder().decode(r.value)
    }
    expect(rest).toBe('second')
    expect(Date.now() - start).toBeGreaterThanOrEqual(550)
  })

  it('a backend that throws gives a retryable 502, not a gateway crash', async () => {
    const res = await call('/api/v1/label/__fake/throw')
    expect(res.status).toBe(502)
    expect(res.headers.get('Retry-After')).toBe('1')
    expect(res.headers.get('x-viz-route')).toBe('query')
  })
})

describe('health', () => {
  const ALL = ['control', 'ingest', 'mcp', 'publisher', 'query', 'ruler']
  const ask = async (e: object) => {
    const res = await handle(new Request(`${BASE}/healthz`), e as Env)
    return { status: res.status, body: (await res.json()) as DeploymentHealth }
  }
  /** A backend that answers what `answer` gives, and counts how often it is asked. */
  const backend = (answer: () => Response | Promise<Response>) => {
    const b = { asked: 0, fetch: async () => (b.asked++, answer()) }
    return b as unknown as Fetcher & { asked: number }
  }
  const says = (release: string, missing: string[] = [], absent: string[] = []) => () => Response.json({ v: 1, ok: missing.length === 0, release, bindings: [], missing, absent }, { status: missing.length ? 503 : 200 })

  it('is healthy when every Worker behind it answers, the publisher included, and says which release each serves', async () => {
    const res = await call('/healthz')
    expect(res.status).toBe(200)
    expect(res.headers.get('x-viz-route')).toBe('health')
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    const body = (await res.json()) as DeploymentHealth
    expect(body).toMatchObject({ v: 1, status: 'healthy', release: 'test', notes: [] })
    expect(Object.keys(body.backends).sort()).toEqual(ALL)
    for (const b of Object.values(body.backends)) expect(b).toMatchObject({ ok: true, status: 200, release: 'test', missing: [], absent: [] })
  })

  it('names a Worker that serves another release, and one that does not say: still 200, as during every deploy', async () => {
    const older = 'a'.repeat(40)
    const { status, body } = await ask({ ...env, QUERY: backend(says(older)), MCP: backend(() => new Response('ok\n')), RULER: backend(() => Response.json({ v: 2, release: 'test' })) })
    expect([status, body.status]).toEqual([200, 'healthy'])
    expect(body.backends.query).toMatchObject({ ok: true, release: older })
    expect(body.backends.mcp).toMatchObject({ ok: true, status: 200, release: null, missing: null, absent: null })
    expect(body.notes).toEqual([`query serves release ${'a'.repeat(12)}, and the gateway test`, 'ruler does not say which release it serves', 'mcp does not say which release it serves'])
    // A gateway that knows no release of its own (a local run) compares none.
    expect((await ask({ ...env, VIZ_RELEASE: undefined, QUERY: backend(says(older)) })).body.notes).toEqual([])
  })

  it('names a Worker that lacks a binding (503) or runs without one (200), and a binding the gateway itself lacks', async () => {
    const lacks = await ask({ ...env, INGEST: backend(says('test', ['FLUSH_QUEUE', 'BUCKET'])) })
    expect([lacks.status, lacks.body.status, lacks.body.notes]).toEqual([503, 'unhealthy', ['ingest lacks FLUSH_QUEUE, BUCKET']])
    expect(lacks.body.backends.ingest).toMatchObject({ ok: false, status: 503, missing: ['FLUSH_QUEUE', 'BUCKET'] })
    const without = await ask({ ...env, INGEST: backend(says('test', [], ['PUBLISHER'])) })
    expect([without.status, without.body.notes]).toEqual([200, ['ingest runs without PUBLISHER']])
    const unbound = await ask({ ...env, MCP: undefined, TENANT: undefined })
    expect([unbound.status, unbound.body.notes]).toEqual([503, ['the gateway lacks its binding to mcp', 'the gateway runs without TENANT (only bootstrap needs it)']])
    expect(unbound.body.backends.mcp).toMatchObject({ ok: false, status: null, error: 'not bound' })
  })

  it('tells a stranger no more than roles, binding names and releases: what else a Worker says of itself stays inside', async () => {
    const { body } = await ask({ ...env, CONTROL: backend(() => Response.json({ ...workerHealth({ VIZ_RELEASE: 'test' }, { needs: [] }), says: ['OAUTH_RL_TENANT: absent'], bucket: 'viz-lake' })) })
    expect(Object.keys(body).sort()).toEqual(['backends', 'checkedMsAgo', 'notes', 'release', 'status', 'v'])
    expect(Object.keys(body.backends.control!).sort()).toEqual(['absent', 'missing', 'ms', 'ok', 'release', 'status'])
    expect(JSON.stringify(body)).not.toMatch(/OAUTH|viz-lake/)
  })

  it('keeps what it found for a few seconds, and asks once however many callers come together', async () => {
    let open = () => {}
    const gate = new Promise<void>((r) => (open = r))
    const query = backend(async () => (await gate, says('test')()))
    const e = { ...env, QUERY: query }
    const together = Array.from({ length: 20 }, () => ask(e))
    await new Promise((r) => setTimeout(r, 60))
    expect(query.asked).toBe(1)
    open()
    const all = await Promise.all(together)
    expect(all.every((r) => r.status === 200 && r.body.backends.query!.ok)).toBe(true)
    const later = await ask(e)
    expect(query.asked).toBe(1)
    expect(later.body.checkedMsAgo).toBeLessThan(KEPT_MS)
    // Not for long: past the few seconds it asks again.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + KEPT_MS + 1 })
    try {
      expect((await ask(e)).body.checkedMsAgo).toBe(0)
      expect(query.asked).toBe(2)
    } finally {
      vi.useRealTimers()
    }
    // Another version's bindings (another env) are never answered with this one's.
    expect((await ask({ ...env, QUERY: backend(says('test', ['BUCKET'])) })).status).toBe(503)
  })

  it('a caller whose check was cut off does not hold the next ones up for good', async () => {
    // The first check never ends (its caller went away, and with it its requests).
    const e = { ...env, QUERY: backend(() => new Promise<Response>(() => {})) as Fetcher }
    void ask(e).catch(() => {})
    await new Promise((r) => setTimeout(r, 30))
    e.QUERY = backend(says('test'))
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6_500 })
    try {
      expect((await ask(e)).status).toBe(200)
    } finally {
      vi.useRealTimers()
    }
  })

  it('the notes, one sentence each', () => {
    const b = (x: Partial<BackendHealth>): BackendHealth => ({ ok: true, status: 200, ms: 1, release: 'r', missing: [], absent: [], ...x })
    expect(notesOn('r', { a: b({}), b: b({ ok: false, status: 500, release: null, missing: null, absent: null }), c: b({ ok: false, status: null, error: 'timeout' }) })).toEqual(['b answered 500', 'b does not say which release it serves', 'c did not answer (timeout)'])
  })

  it('is unhealthy (503) and names the backend when one fails or throws', async () => {
    const down = { fetch: async () => new Response('down', { status: 500 }) } as unknown as Fetcher
    const throws = { fetch: async () => { throw new Error('gone') } } as unknown as Fetcher
    for (const [name, bad] of [['ingest', down], ['control', throws], ['ruler', down], ['mcp', throws], ['publisher', down]] as const) {
      const e = { ...env, [name.toUpperCase()]: bad } as unknown as Env
      const res = await handle(new Request(`${BASE}/healthz`), e)
      expect(res.status).toBe(503)
      const body = (await res.json()) as { status: string; backends: Record<string, { ok: boolean }> }
      expect(body.status).toBe('unhealthy')
      expect(body.backends[name]!.ok).toBe(false)
      for (const other of ALL.filter((n) => n !== name)) expect(body.backends[other]!.ok).toBe(true)
    }
  })

  it('asks each backend its own /healthz; control\'s is control\'s real route, which fails when a binding of its is missing', async () => {
    const asked: string[] = []
    const recording = { fetch: (req: Request) => (asked.push(new URL(req.url).pathname), env.CONTROL.fetch(req)) } as unknown as Fetcher
    const res = await handle(new Request(`${BASE}/healthz`), { ...env, CONTROL: recording } as unknown as Env)
    expect(res.status).toBe(200)
    expect(asked).toEqual(['/healthz'])
    // control's own route answers (control/src/index.ts, run here on this Worker's bindings), without a credential
    const direct = await env.CONTROL.fetch(new Request('https://gateway.internal/healthz'))
    expect([direct.status, ((await direct.json()) as { ok: boolean }).ok]).toEqual([200, true])
    // and it is not the OpenAPI document any more: the old probe would have needed none of control's bindings
    const misconfigured = await control.fetch!(new Request('https://gateway.internal/healthz') as never, { ...env, TENANT: undefined } as never, {} as ExecutionContext)
    expect(misconfigured.status).toBe(503)
    const broken = { fetch: (req: Request) => control.fetch!(req as never, { ...env, TENANT: undefined } as never, {} as ExecutionContext) } as unknown as Fetcher
    const unhealthy = await handle(new Request(`${BASE}/healthz`), { ...env, CONTROL: broken } as unknown as Env)
    expect(unhealthy.status).toBe(503)
    const body = (await unhealthy.json()) as { backends: Record<string, { ok: boolean; status: number }> }
    expect(body.backends.control).toMatchObject({ ok: false, status: 503 })
  })

  it('an isolate asks once, however many callers wait, and keeps what it found for five seconds', async () => {
    let asked = 0
    let answers = 200
    const counted = { fetch: async () => (asked++, await new Promise((r) => setTimeout(r, 50)), new Response('ok', { status: answers })) } as unknown as Fetcher
    const e = { ...env, INGEST: counted, QUERY: counted, CONTROL: counted, RULER: counted, MCP: counted } as unknown as Env
    const get = async () => (await handle(new Request(`${BASE}/healthz`), e)).status
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      expect(await Promise.all(Array.from({ length: 20 }, get))).toEqual(Array(20).fill(200))
      expect(asked).toBe(5)
      answers = 500
      vi.advanceTimersByTime(4_000)
      expect([await get(), asked]).toEqual([200, 5])
      vi.advanceTimersByTime(1_001)
      expect([await get(), asked]).toEqual([503, 10])
      expect([await get(), asked]).toEqual([503, 10])
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses methods other than GET and HEAD', async () => {
    expect((await call('/healthz', { method: 'POST' })).status).toBe(405)
    expect((await call('/healthz', { method: 'HEAD' })).status).toBe(200)
  })
})
