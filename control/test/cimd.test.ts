/**
 * Client ID Metadata Documents (decision D99, src/cimd.ts): the URL rules, the fetch's bounds (the
 * SSRF cases), the document's schema, the cache, the per-host limit, and the whole flow from the
 * authorization page through the approval to tokens, with the network replaced by a stub. Nothing
 * here reaches the network: every fetch is the stub's, and a refused URL must never reach the stub.
 *
 * The three documents in REAL are the ones Claude Code, ChatGPT and VS Code published on
 * 2026-12-09 (fetched then; their shapes, not their bytes, are what matters here).
 */
import { runInDurableObject } from 'cloudflare:test'
import { env } from 'cloudflare:workers'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLIENT_METADATA, OAUTH_SCOPES } from '../../contracts/oauth'
import { STALE_MAX_MS, cacheSeconds, clientDocument, clientIdUrlProblem, parseClientDocument, resetDocumentCache, signDocument, staleCopySentences, verifyDocument } from '../src/cimd'
import { decodeRequest, encodeRequest, oauthConfig } from '../src/oauth'
import { resetLimiterState } from '../src/ratelimit'
import { get, makeKey, newTenant, stubOf, windowRoom } from './helpers'
import worker from '../src/index'
import { ORIGIN, approve, authorize, authorizeUrl, codeOf, exchange, introspect, newRequest, oauthFetch, pkce, refresh } from './oauth'

const KEY = oauthConfig(env).clientKey!
const OWN = ['viz.bitcru.sh', 'vis.bitcru.sh']

const REAL = {
  claudeCode: {
    client_id: 'https://claude.ai/oauth/claude-code-client-metadata',
    client_name: 'Claude Code',
    client_uri: 'https://claude.ai',
    redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  },
  chatgpt: {
    client_id: 'https://chatgpt.com/oauth/client.json',
    client_uri: 'https://chatgpt.com/',
    redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
    client_name: 'ChatGPT',
    logo_uri: 'https://persistent.oaistatic.com/sonic/misc/openai-logo.png',
    token_endpoint_auth_method: 'private_key_jwt',
    token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:jwt-bearer'],
    response_types: ['code'],
    token_endpoint_auth_signing_alg: 'RS256',
    jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
  },
  vscode: {
    client_name: 'Visual Studio Code',
    logo_uri: 'https://code.visualstudio.com/assets/branding/code-stable.png',
    grant_types: ['authorization_code', 'refresh_token', 'urn:ietf:params:oauth:grant-type:device_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
    application_type: 'native',
    client_id: 'https://vscode.dev/oauth/client-metadata.json',
    client_uri: 'https://vscode.dev/product',
    redirect_uris: ['http://127.0.0.1:33418/', 'https://vscode.dev/redirect'],
  },
}

let n = 0
/** A client id URL on a host no other test uses (the cache and the per-host limit are per isolate). */
const fresh = (path = '/oauth/client.json') => `https://app${++n}-${Math.random().toString(36).slice(2, 8)}.example.com${path}`
const docFor = (id: string, extra: Record<string, unknown> = {}) => ({ client_id: id, client_name: 'Test agent', redirect_uris: ['http://127.0.0.1:33418/callback'], ...extra })

interface Served {
  status?: number
  type?: string | null
  body?: string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>
  headers?: Record<string, string>
}
/** A stub network: every call recorded with its init; `serve` decides the answer. */
function network(serve: (url: string) => Served | Promise<Served> | 'hang') {
  const calls: { url: string; init: RequestInit }[] = []
  const f = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    calls.push({ url, init })
    const s = await serve(url)
    if (s === 'hang') {
      return new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted'))))
    }
    const headers = new Headers(s.headers ?? {})
    if (s.type !== null) headers.set('Content-Type', s.type ?? 'application/json')
    const status = s.status ?? 200
    return new Response(status === 204 ? null : (s.body ?? null), { status, headers })
  })
  return { fetch: f as unknown as typeof fetch, calls }
}
const json = (doc: unknown, headers: Record<string, string> = {}): Served => ({ body: JSON.stringify(doc), headers })
const NO_LIMITS = {}

beforeEach(() => {
  resetDocumentCache()
  resetLimiterState()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the client id URL: refused before any fetch', () => {
  const refused: [string, string][] = [
    ['http, not https', 'http://app.example.com/client.json'],
    ['an IPv4 literal (loopback)', 'https://127.0.0.1/client.json'],
    ['an IPv4 literal (private)', 'https://10.0.0.7/client.json'],
    ['an IPv4 literal (link-local, metadata service)', 'https://169.254.169.254/latest/meta-data'],
    ['an IPv4 literal in another notation', 'https://0x7f.1/client.json'],
    ['a decimal IPv4', 'https://2130706433/client.json'],
    ['an IPv6 literal (loopback)', 'https://[::1]/client.json'],
    ['an IPv6 literal (unique local)', 'https://[fd00::1]/client.json'],
    ['an IPv4-mapped IPv6 literal', 'https://[::ffff:10.0.0.1]/client.json'],
    ['localhost', 'https://localhost/client.json'],
    ['a name under localhost', 'https://a.localhost/client.json'],
    ['.internal', 'https://metadata.google.internal/client.json'],
    ['.local', 'https://printer.local/client.json'],
    ['.arpa', 'https://1.0.0.127.in-addr.arpa/client.json'],
    ['a single-label name', 'https://intranet/client.json'],
    ['a port', 'https://app.example.com:8443/client.json'],
    ['the default port written out', 'https://app.example.com:443/client.json'],
    ['user information', 'https://user:pw@app.example.com/client.json'],
    ['a query', 'https://app.example.com/client.json?x=1'],
    ['an empty query', 'https://app.example.com/client.json?'],
    ['a fragment', 'https://app.example.com/client.json#x'],
    ['a root path', 'https://app.example.com/'],
    ['no path', 'https://app.example.com'],
    ['a dot segment', 'https://app.example.com/a/../client.json'],
    ['an upper-case host', 'https://App.example.com/client.json'],
    ['a space', 'https://app.example.com/client .json'],
    ['this server', 'https://viz.bitcru.sh/client.json'],
    ['this server\'s alias', 'https://vis.bitcru.sh/client.json'],
    ['too long', `https://app.example.com/${'a'.repeat(CLIENT_METADATA.maxUrlLength)}`],
    ['a single-label name', 'https://printer/client.json'],
    ['another single-label name', 'https://intranet-wiki/oauth/client.json'],
  ]
  it.each(refused)('%s', async (_what, id) => {
    expect(clientIdUrlProblem(id, OWN)).not.toBeNull()
    const net = network(() => json(docFor(id)))
    const got = await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    expect(got).toMatchObject({ ok: false, transient: false })
    expect(net.calls).toHaveLength(0)
  })

  it('an IP literal is refused as an IP address, by its own check (not only because it fails the DNS-name rules after it)', () => {
    // 0x7f.1 is rewritten by the URL parser and refused as not normal form, before this check.
    for (const id of ['https://127.0.0.1/client.json', 'https://10.0.0.7/client.json', 'https://169.254.169.254/latest/meta-data', 'https://[::1]/client.json', 'https://[fd00::1]/client.json', 'https://[::ffff:a00:1]/client.json']) {
      expect(clientIdUrlProblem(id, OWN), id).toBe('must name a host, not an IP address')
    }
  })

  it('a single-label name is refused by the two-label rule itself (review A8, K30)', () => {
    for (const id of ['https://printer/client.json', 'https://intranet-wiki/oauth/client.json', 'https://a/b']) {
      expect(clientIdUrlProblem(id, OWN), id).toBe('must name a host of at least two DNS labels')
    }
  })

  it('accepts the clients that publish documents today, and an ordinary URL', () => {
    for (const d of Object.values(REAL)) expect(clientIdUrlProblem(d.client_id, OWN)).toBeNull()
    expect(clientIdUrlProblem('https://agent.example.co.uk/.well-known/client', OWN)).toBeNull()
  })
})

describe('the fetch', () => {
  it('asks once, with GET, Accept JSON, no credentials and redirects not followed', async () => {
    const id = fresh()
    const net = network(() => json(docFor(id)))
    const now = 1_800_000_000_000
    const got = await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now })
    expect(got).toEqual({ ok: true, name: 'Test agent', uris: ['http://127.0.0.1:33418/callback'], fromCache: false, fetched: now })
    expect(net.calls).toHaveLength(1)
    const { url, init } = net.calls[0]!
    expect(url).toBe(id)
    expect(init.method).toBe('GET')
    expect(init.redirect).toBe('manual')
    expect(new Headers(init.headers).get('Accept')).toBe('application/json')
    expect(new Headers(init.headers).get('Authorization')).toBeNull()
    expect(new Headers(init.headers).get('Cookie')).toBeNull()
  })

  it.each([301, 302, 303, 307, 308])('a %i redirect (to a private address) is refused, and its target never fetched', async (status) => {
    const id = fresh()
    const net = network(() => ({ status, type: null, headers: { Location: 'http://169.254.169.254/latest/meta-data/' } }))
    const got = await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    expect(got).toMatchObject({ ok: false, transient: false })
    expect((got as { why: string }).why).toMatch(/redirect/)
    expect(net.calls.map((c) => c.url)).toEqual([id])
  })

  it('a document over the size cap is refused by its Content-Length, before the body is read', async () => {
    const id = fresh()
    let pulled = 0
    const body = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          pulled++
          c.enqueue(new Uint8Array(1024))
        },
      },
      { highWaterMark: 0 },
    )
    const net = network(() => ({ body, headers: { 'Content-Length': String(CLIENT_METADATA.maxDocumentBytes + 1) } }))
    const got = await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    expect(got).toMatchObject({ ok: false, transient: false })
    expect((got as { why: string }).why).toMatch(/larger than/)
    expect(pulled).toBe(0)
  })

  it('a document over the size cap without a Content-Length is cut off while streaming', async () => {
    const id = fresh()
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        sent += 1000
        c.enqueue(new TextEncoder().encode(' '.repeat(1000)))
        if (sent > 10 * CLIENT_METADATA.maxDocumentBytes) c.close()
      },
    })
    const net = network(() => ({ body }))
    const got = await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    expect(got).toMatchObject({ ok: false, transient: false })
    expect((got as { why: string }).why).toMatch(/larger than/)
    expect(sent).toBeLessThanOrEqual(CLIENT_METADATA.maxDocumentBytes + 2000)
  })

  it('exactly the size cap is accepted', async () => {
    const id = fresh()
    const doc = JSON.stringify(docFor(id))
    const padded = doc + ' '.repeat(CLIENT_METADATA.maxDocumentBytes - doc.length)
    const got = await clientDocument(NO_LIMITS, id, OWN, { fetch: network(() => ({ body: padded })).fetch })
    expect(got).toMatchObject({ ok: true })
  })

  it('a server that never answers is abandoned at the deadline, and the request aborted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const id = fresh()
    const net = network(() => 'hang')
    const p = clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    await vi.advanceTimersByTimeAsync(CLIENT_METADATA.fetchTimeoutMs + 1)
    const got = await p
    expect(got).toMatchObject({ ok: false, transient: true })
    expect((got as { why: string }).why).toMatch(/did not arrive/)
    expect(net.calls[0]!.init.signal!.aborted).toBe(true)
  })

  it('a body that trickles past the deadline is abandoned too (one deadline over headers and body)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const id = fresh()
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('{"client_id":')) } })
    const net = network(() => ({ body }))
    const p = clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    await vi.advanceTimersByTimeAsync(CLIENT_METADATA.fetchTimeoutMs + 1)
    expect(await p).toMatchObject({ ok: false, transient: true })
  })

  it.each([
    ['text/html', false],
    ['text/plain', false],
    ['application/javascript', false],
    ['application/jsonp', false],
    [null, false],
    ['application/json', true],
    ['application/json; charset=utf-8', true],
    ['Application/JSON', true],
    ['application/oauth-client+json', true],
  ] as const)('Content-Type %s: accepted %s', async (type, ok) => {
    const id = fresh()
    const got = await clientDocument(NO_LIMITS, id, OWN, { fetch: network(() => ({ ...json(docFor(id)), type })).fetch })
    expect(got.ok).toBe(ok)
  })

  it.each([
    [404, false],
    [403, false],
    [204, false],
    [206, false],
    [429, true],
    [500, true],
    [503, true],
  ])('HTTP %i is refused (transient %s)', async (status, transient) => {
    const id = fresh()
    const got = await clientDocument(NO_LIMITS, id, OWN, { fetch: network(() => ({ ...json(docFor(id)), status })).fetch })
    expect(got).toMatchObject({ ok: false, transient })
  })

  it('a network failure is transient', async () => {
    const id = fresh()
    const failing = (async () => {
      throw new TypeError('network')
    }) as unknown as typeof fetch
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: failing })).toMatchObject({ ok: false, transient: true })
  })

  it('a body that is not UTF-8 JSON is refused', async () => {
    for (const body of ['{"client_id":', 'null', '[]', '"x"', new Uint8Array([0xff, 0xfe, 0x7b, 0x7d])]) {
      const id = fresh()
      expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: network(() => ({ body })).fetch })).toMatchObject({ ok: false, transient: false })
    }
  })
})

describe('the document', () => {
  const id = 'https://app.example.com/client.json'
  it('the three published documents are accepted', () => {
    expect(parseClientDocument(REAL.claudeCode.client_id, REAL.claudeCode)).toEqual({ name: 'Claude Code', uris: REAL.claudeCode.redirect_uris })
    expect(parseClientDocument(REAL.chatgpt.client_id, REAL.chatgpt)).toEqual({ name: 'ChatGPT', uris: REAL.chatgpt.redirect_uris })
    expect(parseClientDocument(REAL.vscode.client_id, REAL.vscode)).toEqual({ name: 'Visual Studio Code', uris: REAL.vscode.redirect_uris })
  })
  const refused: [string, unknown][] = [
    ['client_id differs from the URL', docFor('https://other.example.com/client.json')],
    ['client_id differs by a trailing slash', docFor(`${id}/`)],
    ['client_id differs in case', docFor(id.toUpperCase())],
    ['client_id missing', { client_name: 'x', redirect_uris: ['https://app.example.com/cb'] }],
    ['no client_name', { client_id: id, redirect_uris: ['https://app.example.com/cb'] }],
    ['client_name not a string', docFor(id, { client_name: 7 })],
    ['no redirect_uris', docFor(id, { redirect_uris: [] })],
    ['too many redirect_uris', docFor(id, { redirect_uris: Array.from({ length: CLIENT_METADATA.maxRedirectUris + 1 }, (_, i) => `https://app.example.com/${i}`) })],
    ['an http redirect URI off loopback', docFor(id, { redirect_uris: ['http://app.example.com/cb'] })],
    ['a redirect URI with a fragment', docFor(id, { redirect_uris: ['https://app.example.com/cb#x'] })],
    ['a javascript: redirect URI', docFor(id, { redirect_uris: ['javascript:alert(1)'] })],
    ['a client_secret', docFor(id, { client_secret: 's' })],
    ['client_secret_basic', docFor(id, { token_endpoint_auth_method: 'client_secret_basic' })],
    ['client_secret_post among supported', docFor(id, { token_endpoint_auth_methods_supported: ['none', 'client_secret_post'] })],
    ['private_key_jwt only', docFor(id, { token_endpoint_auth_method: 'private_key_jwt' })],
    ['a method not among supported', docFor(id, { token_endpoint_auth_method: 'none', token_endpoint_auth_methods_supported: ['private_key_jwt'] })],
    ['jwks and jwks_uri', docFor(id, { jwks: { keys: [] }, jwks_uri: 'https://app.example.com/jwks' })],
    ['grant_types without authorization_code', docFor(id, { grant_types: ['client_credentials'] })],
    ['response_types without code', docFor(id, { response_types: ['token'] })],
    ['a known field of the wrong type', docFor(id, { scope: ['read'] })],
  ]
  it.each(refused)('refused: %s', (_what, doc) => {
    expect(parseClientDocument(id, doc)).toHaveProperty('why')
  })
  it('the name shown is made safe: control and bidirectional characters removed', () => {
    expect(parseClientDocument(id, docFor(id, { client_name: 'Good‮ lppA\nline' }))).toMatchObject({ name: 'Good lppA line' })
  })
  it('unknown fields are ignored (RFC 7591 §2)', () => {
    expect(parseClientDocument(id, docFor(id, { something_new: { a: 1 } }))).toMatchObject({ name: 'Test agent' })
  })
})

describe('the cache', () => {
  it('Cache-Control: no-store, no-cache and private keep nothing; max-age is bounded', () => {
    expect(cacheSeconds('no-store,no-cache,max-age=0')).toBe(0)
    expect(cacheSeconds('private, max-age=600')).toBe(0)
    expect(cacheSeconds('public, max-age=300')).toBe(300)
    expect(cacheSeconds('max-age=31536000')).toBe(CLIENT_METADATA.cacheMaxSeconds)
    expect(cacheSeconds(null)).toBe(CLIENT_METADATA.cacheDefaultSeconds)
  })

  it('a valid document is kept for its max-age, then fetched again', async () => {
    const id = fresh()
    const net = network(() => json(docFor(id), { 'Cache-Control': 'public, max-age=300' }))
    const t0 = 1_800_000_000_000
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now: t0 })).toMatchObject({ ok: true, fromCache: false })
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now: t0 + 299_000 })).toMatchObject({ ok: true, fromCache: true })
    expect(net.calls).toHaveLength(1)
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now: t0 + 301_000 })).toMatchObject({ ok: true, fromCache: false })
    expect(net.calls).toHaveLength(2)
  })

  it('a year-long max-age is cut to the maximum', async () => {
    const id = fresh()
    const net = network(() => json(docFor(id), { 'Cache-Control': 'max-age=31536000' }))
    const t0 = 1_800_000_000_000
    await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now: t0 })
    await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now: t0 + CLIENT_METADATA.cacheMaxSeconds * 1000 + 1 })
    expect(net.calls).toHaveLength(2)
  })

  it('no-store is fetched every time (VS Code\'s document says so)', async () => {
    const id = fresh()
    const net = network(() => json(docFor(id), { 'Cache-Control': 'no-store,no-cache,max-age=0' }))
    await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    expect(net.calls).toHaveLength(2)
  })

  it('errors and invalid documents are never kept', async () => {
    const id = fresh()
    let answer: Served = { ...json(docFor('https://other.example.com/x')), headers: { 'Cache-Control': 'max-age=3600' } }
    const net = network(() => answer)
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })).toMatchObject({ ok: false })
    answer = { status: 500, body: '{}', headers: { 'Cache-Control': 'max-age=3600' } }
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })).toMatchObject({ ok: false })
    answer = json(docFor(id))
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })).toMatchObject({ ok: true, fromCache: false })
    expect(net.calls).toHaveLength(3)
  })

  it('holds at most cacheEntries documents, the least recently used dropped first', async () => {
    const ids = Array.from({ length: CLIENT_METADATA.cacheEntries + 1 }, () => fresh())
    const net = network((url) => json(docFor(url)))
    for (const id of ids) await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch })
    expect(net.calls).toHaveLength(ids.length)
    // The first was dropped to make room for the last; the second is still there.
    expect(await clientDocument(NO_LIMITS, ids[1]!, OWN, { fetch: net.fetch })).toMatchObject({ fromCache: true })
    expect(await clientDocument(NO_LIMITS, ids[0]!, OWN, { fetch: net.fetch })).toMatchObject({ fromCache: false })
  })
})

describe('the limits: per document URL, and per host for failures only (review A1)', () => {
  beforeEach(() => windowRoom(), 20_000)
  // The test bindings: OAUTH_RL_SOURCE 5 per 60 s, OAUTH_RL_SOURCE_48 8 per 60 s (vitest.config.ts).
  const limits = () => ({ OAUTH_RL_SOURCE: env.RL_TEST_SOURCE, OAUTH_RL_SOURCE_48: env.RL_TEST_SOURCE_48 })
  const host = () => `h${Math.random().toString(36).slice(2, 10)}.example.com`

  it('one URL fetched past its limit is refused transiently without fetching; another URL on the same host is not', async () => {
    const e = limits()
    const h = host()
    const net = network((url) => json(docFor(url), { 'Cache-Control': 'no-store' }))
    const one = `https://${h}/c.json`
    const outcomes = []
    for (let i = 0; i < 6; i++) outcomes.push(await clientDocument(e, one, OWN, { fetch: net.fetch }))
    expect(outcomes.slice(0, 5).every((o) => o.ok)).toBe(true)
    expect(outcomes[5]).toMatchObject({ ok: false, transient: true, retryAfterS: 60 })
    expect(net.calls).toHaveLength(5)
    expect(await clientDocument(e, `https://${h}/other.json`, OWN, { fetch: net.fetch })).toMatchObject({ ok: true, fromCache: false })
  })

  it("the reviewer's reproduction: failures on made-up paths of a host do not block the real document there", async () => {
    const e = limits()
    const h = host()
    const real = `https://${h}/oauth/client-metadata`
    const net = network((url) => (url === real ? json(docFor(url), { 'Cache-Control': 'no-store' }) : { status: 404, body: 'no' }))
    for (let i = 0; i < 5; i++) expect(await clientDocument(e, `https://${h}/x${i}`, OWN, { fetch: net.fetch })).toMatchObject({ ok: false, transient: false })
    expect(await clientDocument(e, real, OWN, { fetch: net.fetch })).toMatchObject({ ok: true, fromCache: false })
  })

  it("the second reviewer's reproduction (round 2, B1): one network spends only its own share of a document no cache keeps", async () => {
    const e = limits()
    const id = `https://${host()}/oauth/client-metadata.json`
    const net = network((url) => json(docFor(url), { 'Cache-Control': 'no-store,no-cache,max-age=0' }))
    const from = (network: string) => clientDocument(e, id, OWN, { fetch: net.fetch, network })
    for (let i = 0; i < 5; i++) expect(await from('v4:198.51.100.7')).toMatchObject({ ok: true, fromCache: false })
    expect(await from('v4:198.51.100.7')).toMatchObject({ ok: false, transient: true })
    // The victim, on another network, is served.
    expect(await from('v4:203.0.113.9')).toMatchObject({ ok: true, fromCache: false })
    // Every network together is bounded by the larger budget (8 here): two more, then none.
    expect(await from('v4:192.0.2.1')).toMatchObject({ ok: true })
    expect(await from('v4:192.0.2.2')).toMatchObject({ ok: true })
    expect(await from('v4:192.0.2.3')).toMatchObject({ ok: false, transient: true })
    expect(net.calls).toHaveLength(8)
  })

  it('through /oauth/authorize, the share is per network as CF-Connecting-IP gives it, and an IPv6 /48 is one network (round 3, C1 and C2: P3, P4)', async () => {
    const id = `https://${host()}/oauth/client-metadata.json`
    const net = network((url) => json(docFor(url), { 'Cache-Control': 'no-store' }))
    vi.stubGlobal('fetch', net.fetch)
    const e = { ...env, ...limits() }
    const { challenge } = await pkce()
    const page = async (ip: string) => {
      const res = await worker.fetch!(new Request(`${ORIGIN}${authorizeUrl(id, challenge)}`, { headers: { 'CF-Connecting-IP': ip } }) as never, e as never, {} as ExecutionContext)
      return res.status
    }
    const b = () => crypto.getRandomValues(new Uint16Array(1))[0]!.toString(16)
    const p48 = `2001:db8:${b()}`
    // One /64 spends the /48's share of this URL (5 here) ...
    for (let i = 0; i < 5; i++) expect(await page(`${p48}:1::${i + 1}`)).toBe(200)
    expect(net.calls).toHaveLength(5)
    // ... so another /64 of the same /48, which the page's own limits still let through, gets no fetch.
    expect(await page(`${p48}:2::1`)).toBe(503)
    expect(net.calls).toHaveLength(5)
    // Other networks are still served: an IPv4 address, and another /48.
    const octet = () => crypto.getRandomValues(new Uint8Array(1))[0]! % 250 + 1
    expect(await page(`10.${octet()}.${octet()}.${octet()}`)).toBe(200)
    expect(await page(`2001:db8:${b()}:1::1`)).toBe(200)
    expect(net.calls).toHaveLength(7)
  })

  it('a failing host gets no fetch of a URL held nowhere here; a URL with a held copy is fetched under its own budget, so a withdrawn document is not pinned (round 2, B2)', async () => {
    const e = limits()
    const h = host()
    const real = `https://${h}/oauth/client-metadata`
    const now = Date.now()
    let withdrawn = false
    const net = network((url) => (url === real && !withdrawn ? json(docFor(url), { 'Cache-Control': 'max-age=10' }) : { status: 404, body: 'no' }))
    expect(await clientDocument(e, real, OWN, { fetch: net.fetch, now })).toMatchObject({ ok: true, fromCache: false })
    // The owner withdraws it. Twenty seconds on, the copy is past its freshness, and nine failures on made-up paths spend the host's budget of eight.
    withdrawn = true
    const later = now + 20_000
    for (let i = 0; i < 9; i++) await clientDocument(e, `https://${h}/x${i}`, OWN, { fetch: net.fetch, now: later, network: `v4:198.51.100.${i}` })
    expect(net.calls.length).toBe(1 + 9)
    expect(await clientDocument(e, `https://${h}/never-seen`, OWN, { fetch: net.fetch, now: later })).toMatchObject({ ok: false, transient: true })
    expect(net.calls.length).toBe(1 + 9)
    // The held URL is fetched all the same, finds the document gone, and its copy is dropped.
    expect(await clientDocument(e, real, OWN, { fetch: net.fetch, now: later })).toMatchObject({ ok: false, transient: false })
    expect(net.calls.length).toBe(1 + 9 + 1)
    expect(await clientDocument(e, real, OWN, { fetch: net.fetch, now: later })).toMatchObject({ ok: false, transient: true })
    // Another host is untouched.
    expect(await clientDocument(e, fresh(), OWN, { fetch: network((url) => json(docFor(url))).fetch, now: later })).toMatchObject({ ok: true })
  })

  it("a held copy is served stale when its own URL's budget refuses, without a fetch (round 2, B2)", async () => {
    const e = limits()
    const id = `https://${host()}/c.json`
    const now = Date.now()
    let serve: () => Served = () => json(docFor(id, { client_name: 'Held' }), { 'Cache-Control': 'max-age=10' })
    const net = network(() => serve())
    expect(await clientDocument(e, id, OWN, { fetch: net.fetch, now, network: 'v4:192.0.2.9' })).toMatchObject({ ok: true, name: 'Held' })
    serve = () => ({ status: 503, body: 'down' })
    const later = now + 20_000
    for (let i = 0; i < 4; i++) expect(await clientDocument(e, id, OWN, { fetch: net.fetch, now: later, network: 'v4:192.0.2.9' })).toMatchObject({ ok: true, stale: true })
    expect(net.calls).toHaveLength(5)
    expect(await clientDocument(e, id, OWN, { fetch: net.fetch, now: later, network: 'v4:192.0.2.9' })).toMatchObject({ ok: true, name: 'Held', stale: true, fetched: now })
    expect(net.calls).toHaveLength(5)
  })

  it('a valid no-store answer drops the held copy: nothing stale is served after it (round 2, B5: N3)', async () => {
    const id = `https://${host()}/c.json`
    let now = Date.now()
    let serve: () => Served = () => json(docFor(id, { client_name: 'Kept' }), { 'Cache-Control': 'max-age=10' })
    const net = network(() => serve())
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now })).toMatchObject({ ok: true, name: 'Kept' })
    now += 20_000
    serve = () => json(docFor(id, { client_name: 'Not kept' }), { 'Cache-Control': 'no-store' })
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now })).toMatchObject({ ok: true, name: 'Not kept', fromCache: false })
    serve = () => ({ status: 503, body: 'down' })
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now })).toMatchObject({ ok: false, transient: true })
  })

  it('stale-if-error: a held document past its freshness is served when its fetch fails for a moment, and dropped when the document is gone', async () => {
    const h = host()
    const id = `https://${h}/c.json`
    let now = Date.now()
    let serve: () => Served = () => json(docFor(id, { client_name: 'Held' }), { 'Cache-Control': 'max-age=10' })
    const net = network(() => serve())
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now })).toMatchObject({ ok: true, name: 'Held' })
    now += 20_000
    serve = () => ({ status: 503, body: 'down' })
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now })).toMatchObject({ ok: true, name: 'Held', stale: true })
    serve = () => ({ status: 404, body: 'gone' })
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now })).toMatchObject({ ok: false, transient: false })
    serve = () => ({ status: 503, body: 'down' })
    expect(await clientDocument(NO_LIMITS, id, OWN, { fetch: net.fetch, now })).toMatchObject({ ok: false, transient: true })
    // And a copy too old to serve is not served.
    const id2 = `https://${h}/d.json`
    serve = () => json(docFor(id2), { 'Cache-Control': 'max-age=10' })
    await clientDocument(NO_LIMITS, id2, OWN, { fetch: net.fetch, now })
    serve = () => ({ status: 503, body: 'down' })
    expect(await clientDocument(NO_LIMITS, id2, OWN, { fetch: net.fetch, now: now + 10_000 + STALE_MAX_MS + 1 })).toMatchObject({ ok: false, transient: true })
  })
})

describe('the snapshot the approval checks', () => {
  it('a stale copy is said with its age and its UTC time (design review round 2, R2-3)', () => {
    const at = Date.UTC(2026, 11, 9, 22, 50, 30)
    expect(staleCopySentences(at, at + (3 * 60 + 40) * 60_000 + 59_000)).toEqual(['viz could not read the address again just now. This is the copy it read 3 h 40 min earlier, at 22:50 UTC.', 'The description may have changed since.'])
    expect(staleCopySentences(at, at + 2 * 3_600_000)[0]).toContain('read 2 h earlier, at 22:50 UTC.')
    expect(staleCopySentences(at, at + 59 * 60_000)[0]).toContain('read 59 min earlier')
    expect(staleCopySentences(at, at + 59_000)[0]).toContain('read less than a minute earlier')
  })

  it('round-trips, and a changed byte, another key or a registration key does not verify', async () => {
    const d = { v: 1 as const, cid: 'https://app.example.com/c.json', name: 'A', uris: ['https://app.example.com/cb'], iat: 1_800_000_000, fetched: 1_799_999_000, stale: false }
    const s = await signDocument(KEY, d)
    expect(await verifyDocument(KEY, s)).toEqual(d)
    // Round 2, B3: the fetch time is signed, never after the signing time, and required.
    expect(await verifyDocument(KEY, await signDocument(KEY, { ...d, fetched: d.iat + 1 }))).toBeNull()
    const { fetched: _f, ...withoutFetched } = d
    expect(await verifyDocument(KEY, await signDocument(KEY, withoutFetched as typeof d))).toBeNull()
    // Design review round 2, R2-1: whether the page showed a stale copy is signed, and required.
    expect(await verifyDocument(KEY, await signDocument(KEY, { ...d, stale: true }))).toEqual({ ...d, stale: true })
    const { stale: _s, ...withoutStale } = d
    expect(await verifyDocument(KEY, await signDocument(KEY, withoutStale as typeof d))).toBeNull()
    expect(await verifyDocument(KEY, await signDocument(KEY, { ...d, stale: 1 } as unknown as typeof d))).toBeNull()
    expect(await verifyDocument('another-test-only-key-not-a-secret-xxxxxxxx', s)).toBeNull()
    expect(await verifyDocument(null, s)).toBeNull()
    const [p, payload, mac] = s.split('.')
    const flipped = payload!.slice(0, 10) + (payload![10] === 'A' ? 'B' : 'A') + payload!.slice(11)
    expect(await verifyDocument(KEY, `${p}.${flipped}.${mac}`)).toBeNull()
  })
})

// ---- the whole flow, through the real Worker and Tenant object ----

/** A person's key that holds admin and every grantable scope. */
const personKey = async (admin: string) => (await makeKey(admin, ['admin', ...OAUTH_SCOPES])).key
const sql = (tenant: string, q: string, ...b: SqlStorageValue[]) => runInDurableObject(stubOf(tenant), (_i, s) => s.storage.sql.exec(q, ...b).toArray())

describe('a client identified by its metadata document, end to end', () => {
  it('the metadata says the server accepts them', async () => {
    const r = await oauthFetch('/.well-known/oauth-authorization-server')
    expect(r.body.client_id_metadata_document_supported).toBe(true)
  })

  it('authorize reads the document, shows where it is published, approve binds it, the token endpoint accepts the URL, refresh works', async () => {
    const id = fresh()
    const net = network(() => json(docFor(id, { client_name: 'Doc agent' })))
    vi.stubGlobal('fetch', net.fetch)
    const { tenant, admin } = await newTenant('cimd')
    const person = await personKey(admin)
    const { verifier, challenge } = await pkce()
    const { res, handle } = await authorize(id, challenge, { scope: 'read' })
    expect(res.status).toBe(200)
    expect(res.text).toContain('Application:  Doc agent')
    expect(res.text).toContain(`Published on: ${new URL(id).hostname}\n              ${id}\n`)
    expect(net.calls).toHaveLength(1)
    const req = decodeRequest(handle)!
    expect(req.client_doc).toMatch(/^vzd1\./)

    const ap = await approve(person, handle!)
    expect(ap.status).toBe(201)
    expect(ap.body.grant.client).toMatchObject({ name: 'Doc agent', documentUrl: id, redirectUris: ['http://127.0.0.1:33418/callback'] })
    const { code } = codeOf(ap.body.redirect)
    const tok = await exchange(id, code, verifier)
    expect(tok.status).toBe(200)
    expect(await introspect(tenant, tok.body.access_token)).toMatchObject({ status: 'active', clientName: 'Doc agent' })
    const again = await refresh(id, tok.body.refresh_token)
    expect(again.status).toBe(200)
    // Another client id cannot use the code's grant.
    const other = await refresh(fresh(), again.body.refresh_token)
    expect(other.status).toBe(400)
    const row = await sql(tenant, 'SELECT client_id, name FROM oauth_clients WHERE tenant = ?', tenant)
    expect(row).toEqual([{ client_id: id, name: 'Doc agent' }])
    expect(net.calls).toHaveLength(1)
  })

  it('the page says what the published-on host is worth, and where the approval code goes (review A7; design review C1-C6)', async () => {
    const id = fresh()
    const docHost = new URL(id).hostname
    vi.stubGlobal('fetch', network(() => json(docFor(id, { redirect_uris: ['http://localhost/callback', `https://${docHost}/cb`, 'https://login.other-cloud.example/cb'] }))).fetch)
    const { challenge } = await pkce()
    const loop = (await authorize(id, challenge, { redirect: 'http://localhost:53123/callback' })).res.text
    const lines = loop.split('\n')
    // The decision rule first, under the title.
    expect(lines.slice(0, 4)).toEqual(['viz: an application asks to use your viz', '', 'Approve only if you started this yourself, just now. Anyone can send you a link to this page.', 'Your answer goes to a program on the computer that opens the "redirect" link (below).'])
    expect(loop).toContain(`Published on: ${docHost}\n              ${id}\n`)
    expect(loop).toContain('Anyone who can put files there could have written it.')
    expect(loop).toContain(`              That is a program on that computer, not ${docHost}.\n              Any program listening on that port can receive the approval code.`)
    // No capitalised labels, no claim of verification, and a line breaks only after a sentence.
    expect(loop).not.toMatch(/WARNING|NOTE|verified/)
    for (const l of lines.filter((x) => x.startsWith('              ') && /[a-z]/.test(x) && !/^ {14}[a-z:]+ {2,}/.test(x) && !x.includes('://'))) expect(l, l).toMatch(/[.:]$/)
    // At most about 125 characters a line, apart from addresses and the curl command (design review round 2, R2-4).
    for (const l of lines.filter((x) => !x.includes('://') && !x.startsWith('    -') && !x.startsWith('request: '))) expect(l.length, l).toBeLessThanOrEqual(125)
    expect(lines).toContain('Opened in a browser, this address shows a page to sign in and approve on.')
    const same = (await authorize(id, challenge, { redirect: `https://${docHost}/cb` })).res.text
    expect(same).toContain('Anyone who can put files there')
    expect(same).toContain(`Your answer goes to ${docHost}: go on only if you know it.`)
    expect(same).not.toMatch(/approval code goes to|program on the computer/)
    const other = (await authorize(id, challenge, { redirect: 'https://login.other-cloud.example/cb' })).res.text
    expect(other).toContain(`              The approval code goes to login.other-cloud.example, not to ${docHost}, which published the description.\n`)
  })

  it('the dry run says what the page says, with where the description was published (design review C3)', async () => {
    const id = fresh()
    const docHost = new URL(id).hostname
    vi.stubGlobal('fetch', network(() => json(docFor(id, { redirect_uris: ['http://localhost/callback', 'https://login.other-cloud.example/cb'] }))).fetch)
    const { admin } = await newTenant('cimd')
    const person = await personKey(admin)
    const { challenge } = await pkce()
    const dry = async (redirect: string) => (await approve(person, (await authorize(id, challenge, { scope: 'read', redirect })).handle!, { dryRun: true })).body
    const loop = await dry('http://localhost:53123/callback')
    expect(loop.publishedOn).toEqual({ host: docHost, uri: id, readAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) })
    expect(loop.warnings.join(' ')).not.toContain('could not read the address again')
    expect(loop.redirect).toBeNull()
    expect(loop.warnings[0]).toMatch(/^Approve only if you started this yourself, just now\./)
    expect(loop.warnings).toContain(`viz read the application's description on ${docHost}. Anyone who can put files there could have written it.`)
    expect(loop.warnings).toContain(`The approval code goes to a program on the computer that opens the "redirect" link (localhost:53123), not ${docHost}. Any program listening on that port can receive it.`)
    const other = await dry('https://login.other-cloud.example/cb')
    expect(other.warnings).toContain(`The approval code goes to login.other-cloud.example, not to ${docHost}, which published the description. Go on only if you know it.`)
    // The stale state (design review round 2, R2-1): the page and the answer both say it is an older
    // copy, with its age and time, and the answer says when it was read.
    const id2 = fresh()
    let serve: Served = json(docFor(id2), { 'Cache-Control': 'max-age=1' })
    vi.stubGlobal('fetch', network(() => serve).fetch)
    await authorize(id2, challenge)
    await new Promise((r) => setTimeout(r, 1_200))
    serve = { status: 503, body: 'down' }
    const { res, handle } = await authorize(id2, challenge, { scope: 'read' })
    const snap = (await verifyDocument(KEY, decodeRequest(handle)!.client_doc))!
    expect(snap.stale).toBe(true)
    const said = /^ {14}(viz could not read the address again just now\. This is the copy it read (?:less than a minute|\d+ min|\d+ h(?: \d+ min)?) earlier, at (\d\d:\d\d) UTC\.)\n {14}(The description may have changed since\.)$/m.exec(res.text)
    expect(said, res.text).not.toBeNull()
    expect(said![2]).toBe(new Date(snap.fetched * 1000).toISOString().slice(11, 16))
    const answer = (await approve(person, handle!, { dryRun: true })).body
    expect(answer.publishedOn).toEqual({ host: new URL(id2).hostname, uri: id2, readAt: new Date(snap.fetched * 1000).toISOString() })
    expect(answer.warnings).toContain(`${said![1]} ${said![3]}`)
    expect(answer.warnings.indexOf(`${said![1]} ${said![3]}`)).toBe(answer.warnings.findIndex((w: string) => w.startsWith("viz read the application's description on")) + 1)
  })

  it('a stale copy is shown as one (round 2, B2)', async () => {
    const id = fresh()
    let serve: Served = json(docFor(id), { 'Cache-Control': 'max-age=1' })
    vi.stubGlobal('fetch', network(() => serve).fetch)
    const { challenge } = await pkce()
    const fresh1 = (await authorize(id, challenge)).res.text
    expect(fresh1).not.toContain('could not read the address again')
    await new Promise((r) => setTimeout(r, 1_200))
    serve = { status: 503, body: 'down' }
    const { res } = await authorize(id, challenge)
    expect(res.status, res.text).toBe(200)
    expect(res.text).toMatch(/viz could not read the address again just now\. This is the copy it read less than a minute earlier, at \d\d:\d\d UTC\.\n {14}The description may have changed since\.\n/)
    // The snapshot signs when the copy was fetched, not when the page signed it (round 2, B3).
    const snap = await verifyDocument(KEY, decodeRequest(/"request":"([A-Za-z0-9_-]+)"/.exec(res.text)![1]!)!.client_doc)
    expect(snap!.fetched).toBeLessThan(snap!.iat)
  })

  it('a redirect_uri the document does not list: a page, no redirect, nothing stored', async () => {
    const id = fresh()
    vi.stubGlobal('fetch', network(() => json(docFor(id))).fetch)
    const { challenge } = await pkce()
    const { res, handle } = await authorize(id, challenge, { redirect: 'https://evil.example.net/cb' })
    expect(res.status).toBe(400)
    expect(res.headers.get('Location')).toBeNull()
    expect(handle).toBeNull()
    expect(res.text).toMatch(/redirect_uri/)
  })

  it('a document naming another client_id: a page, no redirect', async () => {
    const id = fresh()
    vi.stubGlobal('fetch', network(() => json(docFor('https://claude.ai/oauth/claude-code-client-metadata'))).fetch)
    const { challenge } = await pkce()
    const { res, handle } = await authorize(id, challenge)
    expect(res.status).toBe(400)
    expect(res.headers.get('Location')).toBeNull()
    expect(handle).toBeNull()
    // Review A2: what the fetch found is for the operator's log, not for whoever opened the page.
    expect(res.text).toContain('does not serve a usable client metadata document')
    expect(res.text).not.toMatch(/another client_id/)
  })

  it('the page never says what a fetch found (review A2): one text for every terminal failure, one for every transient one', async () => {
    const { challenge } = await pkce()
    const pages = new Set<string>()
    for (const served of [{ status: 404, body: 'no' }, { status: 401, body: 'no' }, { status: 302, body: '', headers: { Location: 'https://a.example/x' } }, { type: 'text/html', body: '<p>' }, { body: 'not json' }, { body: 'x'.repeat(CLIENT_METADATA.maxDocumentBytes + 1) }] as Served[]) {
      const id = fresh()
      vi.stubGlobal('fetch', network(() => served).fetch)
      const { res } = await authorize(id, challenge)
      expect(res.status).toBe(400)
      expect(res.text).not.toMatch(/HTTP \d|redirect|JSON|bytes|Content-Type/)
      pages.add(res.text.replace(id, '<id>'))
    }
    expect(pages.size).toBe(1)
    for (const served of [{ status: 503, body: 'down' }, { status: 429, body: 'slow' }] as Served[]) {
      vi.stubGlobal('fetch', network(() => served).fetch)
      const { res } = await authorize(fresh(), challenge)
      expect(res.status).toBe(503)
      expect(res.text).not.toMatch(/HTTP \d/)
      expect(res.text).toContain('could not be read just now')
    }
  })

  it('a document that cannot be fetched for a moment: 503 with Retry-After, no redirect', async () => {
    const id = fresh()
    vi.stubGlobal('fetch', network(() => ({ status: 503, body: 'down' })).fetch)
    const { challenge } = await pkce()
    const { res, handle } = await authorize(id, challenge)
    expect(res.status).toBe(503)
    expect(res.headers.get('Retry-After')).toBe('60')
    expect(res.headers.get('Location')).toBeNull()
    expect(handle).toBeNull()
  })

  it('a client id naming this server or a private address is never fetched', async () => {
    const net = network(() => json({}))
    vi.stubGlobal('fetch', net.fetch)
    const { challenge } = await pkce()
    for (const id of [`${ORIGIN}/oauth/client.json`, 'https://169.254.169.254/latest', 'https://metadata.google.internal/x']) {
      const { res } = await authorize(id, challenge)
      expect(res.status).toBe(400)
      // Connecting again fails the same way, and the page says so (design review round 2, R2-5).
      expect(res.text).toMatch(/\n\nNothing was stored\. Connecting again will fail the same way until the application's publisher fixes its address\.\n$/)
    }
    expect(net.calls).toHaveLength(0)
  })

  it('approve refuses a request whose snapshot is missing, forged, for another client, or older than the limit', async () => {
    const id = fresh()
    vi.stubGlobal('fetch', network(() => json(docFor(id))).fetch)
    const { admin } = await newTenant('cimd')
    const person = await personKey(admin)
    const { challenge } = await pkce()
    const { handle } = await authorize(id, challenge, { scope: 'read' })
    const req = decodeRequest(handle)!
    const uris = ['http://127.0.0.1:33418/callback']
    const variants: [string, string | undefined][] = [
      ['missing', undefined],
      ['forged with another key', await signDocument('another-test-only-key-not-a-secret-xxxxxxxx', { v: 1, cid: id, name: 'x', uris, iat: Math.floor(Date.now() / 1000), fetched: Math.floor(Date.now() / 1000), stale: false })],
      ['for another client', await signDocument(KEY, { v: 1, cid: fresh(), name: 'x', uris, iat: Math.floor(Date.now() / 1000), fetched: Math.floor(Date.now() / 1000), stale: false })],
      ['too old', await signDocument(KEY, { v: 1, cid: id, name: 'x', uris, iat: Math.floor(Date.now() / 1000) - CLIENT_METADATA.snapshotSeconds - 5, fetched: Math.floor(Date.now() / 1000) - CLIENT_METADATA.snapshotSeconds - 5, stale: false })],
      ['naming another redirect URI', await signDocument(KEY, { v: 1, cid: id, name: 'x', uris: ['https://evil.example.net/cb'], iat: Math.floor(Date.now() / 1000), fetched: Math.floor(Date.now() / 1000), stale: false })],
    ]
    const refuseAll = async (when: string) => {
      for (const [what, doc] of variants) {
        const { client_doc: _drop, ...rest } = req
        const h = encodeRequest(doc === undefined ? rest : { ...rest, client_doc: doc })
        const r = await approve(person, h)
        expect(r.status, `${what}, ${when}`).toBe(422)
      }
    }
    await refuseAll('before the client is bound')
    expect((await approve(person, handle!)).status).toBe(201)
    // Review A8 (K10): the same, once the client is bound in the tenant.
    await refuseAll('after the client is bound')
    expect((await approve(person, (await newRequest(id, { scope: 'read' })).handle!)).status).toBe(201)
  })

  it('an older snapshot does not roll a bound client back (review A3)', async () => {
    const id = fresh()
    const A = 'http://127.0.0.1:33418/callback'
    const B = 'https://app.example.com/dropped'
    vi.stubGlobal('fetch', network(() => json(docFor(id))).fetch)
    const { tenant, admin } = await newTenant('cimd')
    const person = await personKey(admin)
    const { challenge } = await pkce()
    const req = decodeRequest((await authorize(id, challenge, { scope: 'read' })).handle)!
    const at = async (iat: number, uris: string[], name: string, redirect = A, fetched = iat) => encodeRequest({ ...req, code_challenge: (await pkce()).challenge, redirect_uri: redirect, client_doc: await signDocument(KEY, { v: 1, cid: id, name, uris, iat, fetched, stale: false }) })
    const t0 = Math.floor(Date.now() / 1000) - 600
    const older = await at(t0, [A, B], 'Old', B) // read first, approved last
    expect((await approve(person, await at(t0 + 300, [A], 'New'))).status).toBe(201)
    const row = async () => (await sql(tenant, 'SELECT name, redirect_uris, registered_at FROM oauth_clients WHERE tenant = ?', tenant))[0]
    expect(await row()).toMatchObject({ name: 'New', redirect_uris: JSON.stringify([A]), registered_at: (t0 + 300) * 1000 })
    const r = await approve(person, older)
    expect(r.status).toBe(422) // B is not one the client lists now
    expect(await row()).toMatchObject({ name: 'New', redirect_uris: JSON.stringify([A]) })
    // An older snapshot for a URI still listed is approved, and still changes nothing about the client.
    expect((await approve(person, await at(t0 + 100, [A, B], 'Older'))).status).toBe(201)
    expect(await row()).toMatchObject({ name: 'New', redirect_uris: JSON.stringify([A]), registered_at: (t0 + 300) * 1000 })
  })

  it("an older copy signed later does not roll a bound client back either: the content's fetch time orders updates (round 2, B3)", async () => {
    const id = fresh()
    const A = 'http://127.0.0.1:33418/callback'
    const B = 'https://app.example.com/dropped'
    vi.stubGlobal('fetch', network(() => json(docFor(id))).fetch)
    const { tenant, admin } = await newTenant('cimd')
    const person = await personKey(admin)
    const { challenge } = await pkce()
    const req = decodeRequest((await authorize(id, challenge, { scope: 'read' })).handle)!
    const at = async (iat: number, fetched: number, uris: string[], name: string, redirect = A) => encodeRequest({ ...req, code_challenge: (await pkce()).challenge, redirect_uri: redirect, client_doc: await signDocument(KEY, { v: 1, cid: id, name, uris, iat, fetched, stale: false }) })
    const row = async () => (await sql(tenant, 'SELECT name, redirect_uris, registered_at FROM oauth_clients WHERE tenant = ?', tenant))[0]
    const t0 = Math.floor(Date.now() / 1000) - 600
    // Signed later than fetched, so the stored time is the fetch time, not the signing time (round 3, C2: P11).
    expect((await approve(person, await at(t0 + 320, t0 + 300, [A], 'New'))).status).toBe(201)
    expect(await row()).toMatchObject({ name: 'New', registered_at: (t0 + 300) * 1000 })
    // The reviewer's reproduction: an isolate that still holds the old document (A and B) signs it now.
    const r = await approve(person, await at(t0 + 500, t0 + 50, [A, B], 'Old', B))
    expect(r.status).toBe(422)
    expect(await row()).toMatchObject({ name: 'New', redirect_uris: JSON.stringify([A]), registered_at: (t0 + 300) * 1000 })
    // Successively newer content advances the client each time, so content between the two is older
    // than the newest and changes nothing (round 2, B5: N5).
    // The same on update (round 3, C2: P12).
    expect((await approve(person, await at(t0 + 520, t0 + 500, [A], 'Newest'))).status).toBe(201)
    expect(await row()).toMatchObject({ name: 'Newest', registered_at: (t0 + 500) * 1000 })
    expect((await approve(person, await at(t0 + 550, t0 + 400, [A], 'Between'))).status).toBe(201)
    expect(await row()).toMatchObject({ name: 'Newest', registered_at: (t0 + 500) * 1000 })
  })

  it("a fresh copy from the cache is signed with the time it was fetched, so it cannot roll back what was approved since (round 3, C2: P14)", async () => {
    const id = fresh()
    const A = 'http://127.0.0.1:33418/callback'
    vi.stubGlobal('fetch', network(() => json(docFor(id, { client_name: 'Old' }), { 'Cache-Control': 'max-age=300' })).fetch)
    const { tenant, admin } = await newTenant('cimd')
    const person = await personKey(admin)
    const { challenge } = await pkce()
    const first = decodeRequest((await authorize(id, challenge, { scope: 'read' })).handle)!
    const fetchedAt = (await verifyDocument(KEY, first.client_doc))!.fetched
    expect((await approve(person, encodeRequest(first))).status).toBe(201)
    // Another isolate reads the changed document a second later, and that is approved.
    const later = signDocument(KEY, { v: 1, cid: id, name: 'New', uris: [A], iat: fetchedAt + 1, fetched: fetchedAt + 1, stale: false })
    await new Promise((r) => setTimeout(r, 2_100))
    expect((await approve(person, encodeRequest({ ...first, code_challenge: (await pkce()).challenge, client_doc: await later }))).status).toBe(201)
    const row = async () => (await sql(tenant, 'SELECT name, registered_at FROM oauth_clients WHERE tenant = ?', tenant))[0]
    expect(await row()).toEqual({ name: 'New', registered_at: (fetchedAt + 1) * 1000 })
    // This isolate still holds the first copy, fresh: its page signs the first fetch time, not now.
    const again = decodeRequest((await newRequest(id, { scope: 'read' })).handle)!
    const snap = (await verifyDocument(KEY, again.client_doc))!
    expect(snap).toMatchObject({ name: 'Old', fetched: fetchedAt, stale: false })
    expect(snap.iat).toBeGreaterThanOrEqual(fetchedAt + 2)
    expect((await approve(person, encodeRequest(again))).status).toBe(201)
    expect(await row()).toEqual({ name: 'New', registered_at: (fetchedAt + 1) * 1000 })
  })

  it('a bound document client approved again takes what the document says now', async () => {
    const id = fresh()
    let doc = docFor(id, { client_name: 'Old name' })
    vi.stubGlobal('fetch', network(() => json(doc, { 'Cache-Control': 'no-store' })).fetch)
    const { tenant, admin } = await newTenant('cimd')
    const person = await personKey(admin)
    const { challenge } = await pkce()
    expect((await approve(person, (await authorize(id, challenge, { scope: 'read' })).handle!)).status).toBe(201)
    doc = docFor(id, { client_name: 'New name', redirect_uris: ['https://app.example.com/cb'] })
    const { handle } = await newRequest(id, { scope: 'read', redirect: 'https://app.example.com/cb' })
    const ap = await approve(person, handle!)
    expect(ap.status).toBe(201)
    expect(ap.body.grant.client).toMatchObject({ name: 'New name', redirectUris: ['https://app.example.com/cb'] })
    expect(await sql(tenant, 'SELECT name FROM oauth_clients WHERE tenant = ?', tenant)).toEqual([{ name: 'New name' }])
    // The old redirect is no longer one the document lists: a request for it is refused at the page.
    const { res } = await authorize(id, challenge, { scope: 'read' })
    expect(res.status).toBe(400)
  })

  it('a grant view lists documentUrl null for a registered client', async () => {
    const { admin } = await newTenant('cimd')
    const person = await personKey(admin)
    const { connect } = await import('./oauth')
    const c = await connect(person)
    const g = await get(admin, `/oauth/grants/${c.grant.id}`)
    expect(g.body.grant.client.documentUrl).toBeNull()
  })
})
