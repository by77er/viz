/**
 * How MCP clients added by URL connect (D99, D100, D102), driven by the official SDKs of both eras
 * (v2 2.4.0, which speaks 2026-07-28, and v1 1.32.2, which speaks the 2025 revisions), against the
 * real control plane as authorization server, in-process, routed as the gateway routes:
 *   - a client identified by a Client ID Metadata Document, listening on a loopback port its
 *     document does not name (as Claude Code's does), registers nothing;
 *   - a client given the alias https://vis.bitcru.sh/mcp discovers that URL's own metadata and gets
 *     tokens good there, and only there;
 *   - the counterfactual: with the alias unknown to the agent surface (the metadata naming the
 *     canonical resource, which is what a client meets after D75's 308), both SDKs refuse to go on.
 * The network the authorization server fetches documents from is a stub (vi.stubGlobal).
 */
import { auth, type OAuthClientMetadata, type OAuthClientProvider, Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { auth as v1Auth } from '@modelcontextprotocol/sdk/client/auth.js'
import { Client as V1Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport as V1Transport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { OAUTH_SCOPES } from '../../contracts/oauth'
import { NOT_APPROVED, type QueryClient, httpQueryClient, metricsOnly } from '../src/clients'
import { resetDocumentCache } from '../../control/src/cimd'
import { type Harness, controlCall, controlFetcher, harness, makeKey, newTenant, telemetry } from './helpers'

const VIZ = 'https://viz.bitcru.sh'
const VIS = 'https://vis.bitcru.sh'
const START = 'read dashboards:read monitors:read'

let h: Harness
let noAlias: Harness
beforeAll(() => {
  h = harness()
  // The agent surface without the alias list: what a client reached through D75's 308 met.
  noAlias = harness({ env: { VIZ_HOST_ALIASES: '[]' } })
})
afterEach(() => {
  vi.unstubAllGlobals()
  resetDocumentCache()
})

/** The gateway: /mcp and the resource metadata to the agent surface on either host; the authorization server's paths to control. Every path asked is recorded. */
function gateway(agent: Harness, seen: string[] = []) {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const req = new Request(input, init)
    const u = new URL(req.url)
    seen.push(`${req.method} ${u.host}${u.pathname}`)
    return u.pathname === '/mcp' || u.pathname.startsWith('/.well-known/oauth-protected-resource') ? agent.fetch(req) : controlFetcher.fetch(req)
  }
}

/** What a person approved for metrics may not use (D110, point 8): every method of the client, so that one added later is asked about here. */
describe('metricsOnly', () => {
  it('passes what reads metrics, and answers every other method itself', async () => {
    const METRICS = ['instant', 'range', 'labelNames', 'labelValues', 'series', 'metadata', 'plan']
    const asked: string[] = []
    const names = Object.keys(httpQueryClient({ fetch: async () => new Response() }, 'x'))
    expect(names).toEqual(expect.arrayContaining([...METRICS, 'signalPlan', 'searchTraces', 'traceMetrics', 'trace', 'traceTags', 'traceTagValues', 'logs', 'logsAt', 'logLabels', 'logLabelValues', 'logStreams']))
    const client = metricsOnly(Object.fromEntries(names.map((n) => [n, async () => (asked.push(n), { ok: true })])) as unknown as QueryClient) as unknown as Record<string, () => Promise<unknown>>
    for (const n of names) {
      const r = await client[n]!()
      if (METRICS.includes(n)) expect(r, n).toEqual({ ok: true })
      else expect(r, n).toMatchObject({ ok: false, status: 403, errorType: NOT_APPROVED })
    }
    expect(asked.sort()).toEqual([...METRICS].sort())
  })
})

class Provider implements OAuthClientProvider {
  info: any
  saved: any
  verifier = ''
  authUrl: URL | null = null
  constructor(
    readonly redirect: string,
    readonly clientMetadataUrl?: string,
  ) {}
  get redirectUrl() {
    return this.redirect
  }
  get clientMetadata(): OAuthClientMetadata {
    return { client_name: 'SDK client', redirect_uris: [this.redirect], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }
  }
  state() {
    return 'st'
  }
  clientInformation() {
    return this.info
  }
  saveClientInformation(i: any) {
    this.info = i
  }
  tokens() {
    return this.saved
  }
  saveTokens(t: any) {
    this.saved = t
  }
  redirectToAuthorization(u: URL) {
    this.authUrl = u
  }
  saveCodeVerifier(v: string) {
    this.verifier = v
  }
  codeVerifier() {
    return this.verifier
  }
}

/** The person: reads the page the authorization URL shows, approves with their key, returns the callback. */
async function approveAt(url: URL, key: string, route: ReturnType<typeof gateway>): Promise<URL> {
  const page = await (await route(url)).text()
  const handle = /"request":"([A-Za-z0-9_-]+)"/.exec(page)?.[1]
  if (!handle) throw new Error(`no request on the page: ${page.slice(0, 400)}`)
  const ap = await controlCall(key, 'POST', '/oauth/approve', { request: handle })
  if (ap.status !== 201) throw new Error(`approve ${ap.status} ${JSON.stringify(ap.body)}`)
  return new URL(ap.body.redirect)
}

const person = async (label: string) => {
  const t = await newTenant(label)
  telemetry(h, t.tenant)
  telemetry(noAlias, t.tenant)
  return { ...t, key: (await makeKey(t.admin, ['admin', ...OAUTH_SCOPES])).key }
}

const ERAS = [
  {
    era: 'SDK v2 (2026-07-28)',
    auth: (p: Provider, o: { serverUrl: string; fetchFn: ReturnType<typeof gateway>; authorizationCode?: string; iss?: string }) => auth(p, o),
    tools: async (server: string, p: Provider, route: ReturnType<typeof gateway>) => {
      const c = new Client({ name: 'v2', version: '1' })
      await c.connect(new StreamableHTTPClientTransport(new URL(server), { authProvider: p, fetch: route }))
      const names = (await c.listTools()).tools.map((t) => t.name)
      await c.close()
      return names
    },
  },
  {
    era: 'SDK v1 (2025-11-25)',
    auth: (p: Provider, o: { serverUrl: string; fetchFn: ReturnType<typeof gateway>; authorizationCode?: string }) => v1Auth(p as never, { serverUrl: o.serverUrl, fetchFn: o.fetchFn, ...(o.authorizationCode ? { authorizationCode: o.authorizationCode } : {}) }),
    tools: async (server: string, p: Provider, route: ReturnType<typeof gateway>) => {
      const c = new V1Client({ name: 'v1', version: '1' })
      await c.connect(new V1Transport(new URL(server), { authProvider: p as never, fetch: route }))
      const names = (await c.listTools()).tools.map((t) => t.name)
      await c.close()
      return names
    },
  },
] as const

describe.each(ERAS)('$era', ({ era, auth: authorize, tools }) => {
  it('a client with a metadata document URL: no registration, the URL is its client id, a loopback port its document does not name is accepted, tools listed', async () => {
    const p0 = await person('cimd')
    const docUrl = `https://agent-${Math.random().toString(36).slice(2, 8)}.example.com/oauth/client.json`
    const doc = { client_id: docUrl, client_name: `Doc client (${era})`, redirect_uris: ['http://127.0.0.1/callback', 'http://localhost/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }
    const net = vi.fn(async (u: RequestInfo | URL) => (String(u instanceof Request ? u.url : u) === docUrl ? new Response(JSON.stringify(doc), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=300' } }) : new Response('no', { status: 404 })))
    vi.stubGlobal('fetch', net)
    const seen: string[] = []
    const route = gateway(h, seen)
    const provider = new Provider('http://127.0.0.1:49152/callback', docUrl)

    expect(await authorize(provider, { serverUrl: `${VIZ}/mcp`, fetchFn: route })).toBe('REDIRECT')
    expect(provider.authUrl!.searchParams.get('client_id')).toBe(docUrl)
    expect(provider.authUrl!.searchParams.get('redirect_uri')).toBe('http://127.0.0.1:49152/callback')
    expect(seen.some((s) => s.endsWith('/oauth/register'))).toBe(false)
    const cb = await approveAt(provider.authUrl!, p0.key, route)
    expect(`${cb.origin}${cb.pathname}`).toBe('http://127.0.0.1:49152/callback')
    expect(await authorize(provider, { serverUrl: `${VIZ}/mcp`, fetchFn: route, authorizationCode: cb.searchParams.get('code')!, iss: cb.searchParams.get('iss')! })).toBe('AUTHORIZED')
    expect(provider.saved.scope).toBe(START)
    expect(await tools(`${VIZ}/mcp`, provider, route)).toContain('search_telemetry')
    // The document was read once, by the authorization page: the approval and the token endpoint used the signed snapshot and the URL.
    expect(net).toHaveBeenCalledTimes(1)
  })

  it('a client given the alias URL discovers its own metadata, gets tokens for it, and they are good there only', async () => {
    const p0 = await person('alias')
    const route = gateway(h)
    const provider = new Provider('http://127.0.0.1:33418/callback')
    expect(await authorize(provider, { serverUrl: `${VIS}/mcp`, fetchFn: route })).toBe('REDIRECT')
    const url = provider.authUrl!
    // One authorization server for both hosts: the canonical one.
    expect(`${url.origin}${url.pathname}`).toBe(`${VIZ}/oauth/authorize`)
    expect(url.searchParams.get('resource')).toBe(`${VIS}/mcp`)
    const cb = await approveAt(url, p0.key, route)
    expect(await authorize(provider, { serverUrl: `${VIS}/mcp`, fetchFn: route, authorizationCode: cb.searchParams.get('code')!, iss: cb.searchParams.get('iss')! })).toBe('AUTHORIZED')
    expect(await tools(`${VIS}/mcp`, provider, route)).toContain('search_telemetry')
    // The same token at the canonical address: another audience.
    const at = await h.fetch(new Request(`${VIZ}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${provider.saved.access_token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }))
    expect(at.status).toBe(401)
    expect(at.headers.get('WWW-Authenticate')).toContain(`resource_metadata="${VIZ}/.well-known/oauth-protected-resource/mcp"`)
  })

  it('the counterfactual: an agent surface that does not know the alias names the canonical resource there, and the client refuses (RFC 9728 §3.3)', async () => {
    const provider = new Provider('http://127.0.0.1:33418/callback')
    const seen: string[] = []
    await expect(authorize(provider, { serverUrl: `${VIS}/mcp`, fetchFn: gateway(noAlias, seen) })).rejects.toThrow(/resource|match/i)
    expect(seen.some((s) => s.includes('/oauth/authorize') || s.includes('/oauth/register'))).toBe(false)
  })
})

describe('the alias, by hand', () => {
  it('401 and metadata on the alias name the alias; the root form is 404 there too', async () => {
    const r = await h.fetch(new Request(`${VIS}/mcp`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-06-18' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }))
    expect(r.status).toBe(401)
    expect(r.headers.get('WWW-Authenticate')).toBe(`Bearer realm="viz", resource_metadata="${VIS}/.well-known/oauth-protected-resource/mcp", scope="${START}"`)
    const prm = (await (await h.fetch(new Request(`${VIS}/.well-known/oauth-protected-resource/mcp`))).json()) as any
    expect(prm).toMatchObject({ resource: `${VIS}/mcp`, authorization_servers: [VIZ] })
    const root = await h.fetch(new Request(`${VIS}/.well-known/oauth-protected-resource`))
    expect(root.status).toBe(404)
    expect(((await root.json()) as any).resource_metadata).toBe(`${VIS}/.well-known/oauth-protected-resource/mcp`)
  })

  it('a host that is not an alias (a look-alike, a sub-domain) gets the canonical resource, never its own', async () => {
    for (const host of ['vis.bitcru.sh.evil.example', 'x.vis.bitcru.sh', 'evil.example']) {
      const prm = (await (await h.fetch(new Request(`https://${host}/.well-known/oauth-protected-resource/mcp`))).json()) as any
      expect(prm.resource, host).toBe(`${VIZ}/mcp`)
    }
  })

  it('an unreadable alias list is no alias: the canonical resource everywhere', async () => {
    const bad = harness({ env: { VIZ_HOST_ALIASES: 'not json' } })
    const prm = (await (await bad.fetch(new Request(`${VIS}/.well-known/oauth-protected-resource/mcp`))).json()) as any
    expect(prm.resource).toBe(`${VIZ}/mcp`)
  })
})
