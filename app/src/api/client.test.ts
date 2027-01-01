import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONNECTION } from '../lib/connection'
import { parseRetryAfter, PromApiError, PromClient } from './client'
import { COST_HEADERS, createMockApi } from '../../mock/handler'

function fakeFetch(status: number, body: string, statusText = '') {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(body, { status, statusText }))
}

describe('PromClient', () => {
  it('posts range queries form-encoded with a bearer token that never enters the URL', async () => {
    const f = fakeFetch(200, JSON.stringify({ status: 'success', data: { resultType: 'matrix', result: [] }, warnings: ['w'] }))
    const c = new PromClient({ baseUrl: 'https://viz.example.com/', token: 's3cret', fetch: f })
    const r = await c.queryRange('up{a="b"}', 100, 200, 15)
    expect(r).toEqual({ data: { resultType: 'matrix', result: [] }, warnings: ['w'], infos: [], cost: {} })
    const [url, init] = f.mock.calls[0]!
    expect(url).toBe('https://viz.example.com/api/v1/query_range')
    expect(String(url)).not.toContain('s3cret')
    expect(init!.method).toBe('POST')
    expect(init!.body).toBe('query=up%7Ba%3D%22b%22%7D&start=100&end=200&step=15')
    expect(String(init!.body)).not.toContain('s3cret')
    expect(new Headers(init!.headers).get('Authorization')).toBe('Bearer s3cret')
  })

  it('sends no Authorization header without a token and encodes label names', async () => {
    const f = fakeFetch(200, JSON.stringify({ status: 'success', data: ['a'] }))
    const c = new PromClient({ fetch: f })
    await c.labelValues('weird/name', { match: ['up', '{job="x"}'] })
    const [url, init] = f.mock.calls[0]!
    expect(url).toBe('/api/v1/label/weird%2Fname/values?match%5B%5D=up&match%5B%5D=%7Bjob%3D%22x%22%7D')
    expect(new Headers(init!.headers).has('Authorization')).toBe(false)
  })

  it('surfaces the Prometheus error envelope (with a 4xx status)', async () => {
    const f = fakeFetch(400, JSON.stringify({ status: 'error', errorType: 'bad_data', error: 'invalid parameter "query": 1:5: parse error: unexpected end of input' }))
    const err = await new PromClient({ fetch: f }).query('sum(').catch((e) => e)
    expect(err).toBeInstanceOf(PromApiError)
    expect(err).toMatchObject({ errorType: 'bad_data', status: 400, message: 'invalid parameter "query": 1:5: parse error: unexpected end of input' })
  })

  it('surfaces an error envelope even with HTTP 200', async () => {
    const f = fakeFetch(200, JSON.stringify({ status: 'error', errorType: 'execution', error: 'boom' }))
    await expect(new PromClient({ fetch: f }).query('x')).rejects.toMatchObject({ errorType: 'execution', message: 'boom' })
  })

  it('reports non-JSON HTTP failures and hints at the API key on 401', async () => {
    await expect(new PromClient({ fetch: fakeFetch(502, '<html>Bad Gateway</html>', 'Bad Gateway') }).labels()).rejects.toMatchObject({
      errorType: 'http',
      status: 502,
      message: 'HTTP 502 Bad Gateway',
    })
    const e = await new PromClient({ fetch: fakeFetch(401, '', 'Unauthorized') }).labels().catch((x) => x)
    expect(e.message).toContain('API key')
  })

  it('rejects a 200 that is not an API envelope', async () => {
    await expect(new PromClient({ fetch: fakeFetch(200, '<html></html>') }).labels()).rejects.toMatchObject({ errorType: 'parse' })
    await expect(new PromClient({ fetch: fakeFetch(200, '{"hello":1}') }).labels()).rejects.toMatchObject({ errorType: 'parse' })
  })

  it('wraps network failures', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    await expect(new PromClient({ baseUrl: 'http://x', fetch: f as unknown as typeof fetch }).labels()).rejects.toMatchObject({
      errorType: 'network',
      status: 0,
      message: 'Cannot reach http://x: Failed to fetch',
    })
  })

  it('passes the AbortSignal through and lets aborts propagate unchanged', async () => {
    const ac = new AbortController()
    const f = vi.fn(
      (_i: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init!.signal!.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
        }),
    )
    const p = new PromClient({ fetch: f }).queryRange('up', 0, 1, 1, { signal: ac.signal })
    ac.abort()
    const e = await p.catch((x) => x)
    expect(e).not.toBeInstanceOf(PromApiError)
    expect(e.name).toBe('AbortError')
    expect(f.mock.calls[0]![1]!.signal).toBe(ac.signal)
  })

  it('works end to end against the mock backend', async () => {
    const api = createMockApi({ requireToken: 'tok' })
    const c = new PromClient({ baseUrl: 'http://mock', token: 'tok', fetch: api.fetch })
    expect((await c.buildInfo()).mock).toBe(true)
    expect(await c.labelValues('service', { match: ['up'] })).toEqual(['auth', 'catalog', 'checkout', 'orders'])
    expect((await c.series(['up{service="auth"}'])).length).toBe(3)
    const r = await c.queryRange('sum by (service) (rate(http_requests_total[5m]))', 1795000000, 1795000600, 60)
    expect(r.data.result.length).toBe(4)
    expect(r.data.result[0]!.values.length).toBe(11)
    await expect(c.queryRange('sum by (', 1795000000, 1795000600, 60)).rejects.toMatchObject({ errorType: 'bad_data', status: 400 })
    await expect(new PromClient({ baseUrl: 'http://mock', token: 'wrong', fetch: api.fetch }).labels()).rejects.toMatchObject({ status: 401 })
    // The cost headers come back with the result, as the real API sends them.
    expect(r.cost['x-viz-execution']).toBe('single')
    expect(Object.keys(r.cost).sort()).toEqual(COST_HEADERS.map((h) => h.toLowerCase()).sort())
  })

  it('keeps Retry-After, as seconds or as a date, on errors with and without an envelope', async () => {
    const busy = new Response(JSON.stringify({ status: 'error', errorType: 'unavailable', error: 'a storage component did not answer; retry' }), {
      status: 503,
      headers: { 'Retry-After': '1' },
    })
    const e1 = await new PromClient({ fetch: vi.fn(async () => busy) }).query('up').catch((x) => x)
    expect(e1).toMatchObject({ errorType: 'unavailable', status: 503, retryAfterMs: 1000 })
    const limited = new Response('error code: 1015', { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '10' } })
    const e2 = await new PromClient({ fetch: vi.fn(async () => limited) }).query('up').catch((x) => x)
    expect(e2).toMatchObject({ errorType: 'http', status: 429, retryAfterMs: 10_000, message: 'HTTP 429 Too Many Requests' })
    const timeout = new Response(JSON.stringify({ status: 'error', errorType: 'timeout', error: 'query timed out' }), { status: 503 })
    expect(await new PromClient({ fetch: vi.fn(async () => timeout) }).query('up').catch((x) => x)).toMatchObject({ retryAfterMs: null })
  })

  it('reads infos and the cost headers of a success', async () => {
    const res = new Response(JSON.stringify({ status: 'success', data: [], infos: ['PromQL info: metric might not be a counter'] }), {
      headers: { 'X-Viz-Engine-Ms': '12', 'X-Viz-Route': 'query', 'Content-Type': 'application/json' },
    })
    const r = await new PromClient({ fetch: vi.fn(async () => res) }).labels()
    expect(r).toEqual([])
    const full = await new PromClient({
      fetch: vi.fn(async () => new Response(JSON.stringify({ status: 'success', data: { resultType: 'matrix', result: [] }, infos: ['i'] }), { headers: { 'X-Viz-Engine-Ms': '12', 'x-viz-route': 'query' } })),
    }).queryRange('up', 0, 1, 1)
    expect(full.infos).toEqual(['i'])
    expect(full.cost).toEqual({ 'x-viz-engine-ms': '12' })
  })
})

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates, and nothing else', () => {
    expect(parseRetryAfter('30')).toBe(30_000)
    expect(parseRetryAfter(' 0 ')).toBe(0)
    expect(parseRetryAfter(null)).toBeNull()
    expect(parseRetryAfter('soon')).toBeNull()
    expect(parseRetryAfter('-5')).toBeNull()
    const now = Date.UTC(2026, 10, 18, 12, 0, 0)
    expect(parseRetryAfter('Wed, 18 Nov 2026 12:00:07 GMT', now)).toBe(7000)
    expect(parseRetryAfter('Wed, 18 Nov 2026 11:00:00 GMT', now)).toBe(0)
  })
})

describe('a read nobody waits for (D122)', () => {
  it('takes an answer in when it is told to, and not when it comes: a matrix and any other', async () => {
    const api = createMockApi()
    // With a time limit too: it must not drop what else its caller asked for.
    for (const [ask, limit] of [['queryRangeMatrix', {}], ['query', {}], ['query', { within: 10_000 }], ['queryRangeMatrix', { within: 10_000 }]] as const) {
      const log: string[] = []
      const fetchFn: typeof fetch = async (input, init) => {
        const res = await api.fetch(input, init)
        const reader = res.body!.getReader()
        // Without a store of its own, so that nothing is read ahead of whoever reads it.
        const body = new ReadableStream<Uint8Array>({ pull: async (c) => { log.push('read'); const { done, value } = await reader.read(); if (done) c.close(); else c.enqueue(value) } }, { highWaterMark: 0 })
        return new Response(body, { status: res.status, headers: res.headers })
      }
      let go = () => {}
      const opts = { ...limit, beforeReading: () => new Promise<void>((r) => { log.push('told'); go = r }) }
      const client = new PromClient({ fetch: fetchFn })
      const answer = ask === 'query' ? client.query('up', 1_763_465_400, opts) : client.queryRangeMatrix('up', 1_763_461_800, 1_763_465_400, 60, opts)
      await vi.waitFor(() => expect(log).toContain('told'))
      await new Promise((r) => setTimeout(r, 20))
      expect(log).toEqual(['told'])
      go()
      await answer
      expect(log.length).toBeGreaterThan(1)
    }
  })
})

describe('no answer (D122)', () => {
  afterEach(() => vi.restoreAllMocks())
  const told = () => {
    const said: string[] = []
    vi.spyOn(CONNECTION, 'answered').mockImplementation(() => void said.push('answered'))
    vi.spyOn(CONNECTION, 'failed').mockImplementation(() => void said.push('failed'))
    return said
  }
  /** Never answers; ends as `fetch` does when its signal is aborted. */
  const silent = vi.fn((_i: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(init!.signal!.reason as Error))))
  /** Begins an answer and is cut off in the middle of it. */
  const cut = async () => {
    let n = 0
    const body = new ReadableStream<Uint8Array>({ pull: (c) => (n++ === 0 ? c.enqueue(new TextEncoder().encode('{"status":"success","data":{')) : c.error(new TypeError('network error'))) })
    return new Response(body, { status: 200 })
  }

  it('one that does not come within the time is a request without an answer, not one somebody ended', async () => {
    const said = told()
    const c = new PromClient({ fetch: silent })
    for (const ask of [() => c.queryRangeMatrix('up', 0, 60, 60, { within: 20 }), () => c.json('GET', '/x', undefined, { within: 20 }), () => c.dashboards({}, { within: 20 }), () => c.whoami({ within: 20 }), () => c.labels({}, { within: 20 })]) {
      await expect(ask()).rejects.toMatchObject({ errorType: 'network', status: 0, message: 'No answer in 0.02 s' })
    }
    expect(said).toEqual(Array(5).fill('failed'))
  })

  it('leaving before that is an abort, as without a time', async () => {
    const said = told()
    const away = new AbortController()
    const p = new PromClient({ fetch: silent }).json('GET', '/x', undefined, { signal: away.signal, within: 10_000 })
    away.abort()
    await expect(p).rejects.toMatchObject({ name: 'AbortError' })
    expect(said).toEqual([])
  })

  it('an answer cut off in the middle is the network\'s failure, not a broken answer', async () => {
    const said = told()
    const c = new PromClient({ fetch: cut })
    for (const ask of [() => c.queryRangeMatrix('up', 0, 60, 60), () => c.json('GET', '/x', undefined), () => c.dashboards({}), () => c.whoami(), () => c.query('up')]) {
      await expect(ask()).rejects.toMatchObject({ errorType: 'network', message: 'The answer was cut off: network error' })
    }
    expect(said).toEqual(Array(5).fill(['answered', 'failed']).flat())
  })

  it('tells the page whether viz can be reached: any answer is one, whatever it says', async () => {
    const said = told()
    await new PromClient({ fetch: fakeFetch(503, '') }).labels().catch(() => {})
    await new PromClient({ fetch: () => Promise.reject(new TypeError('Failed to fetch')) }).labels().catch(() => {})
    expect(said).toEqual(['answered', 'failed'])
  })

  it('asks whether anything answers without waiting for the page\'s six requests, and never from the HTTP cache', async () => {
    const said = told()
    const away = new AbortController()
    const stuck = Array.from({ length: 6 }, () => new PromClient({ fetch: silent }).labels({}, { signal: away.signal }).catch(() => {}))
    const f = fakeFetch(200, '{}')
    await new PromClient({ fetch: f }).reach(new AbortController().signal)
    expect(said).toEqual(['answered'])
    expect(f.mock.calls[0]![1]).toMatchObject({ method: 'GET', cache: 'no-store' })
    away.abort()
    await Promise.all(stuck)
  })

  it('what a page reads again to know what it is now never comes from the HTTP cache', async () => {
    told()
    const f = fakeFetch(200, '{}')
    const c = new PromClient({ fetch: f })
    await Promise.allSettled([c.whoami(), c.dashboards({}), c.dashboard('x'), c.json('GET', '/x', undefined)])
    expect(f.mock.calls.map(([, init]) => init!.cache)).toEqual(Array(4).fill('no-store'))
  })
})
