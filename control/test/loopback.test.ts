/**
 * Loopback redirect URIs on any port (decision D100, contracts/oauth.ts `redirectUriMatches`,
 * RFC 8252 §7.3): a native client registers `http://127.0.0.1/callback` (or `localhost`, or `[::1]`)
 * and listens on whatever port the system gives it. Only the port may differ, only on a loopback
 * URI the client registered; the code stays bound to the exact URI the request named.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OAUTH_SCOPES, redirectUriMatches } from '../../contracts/oauth'
import { resetDocumentCache } from '../src/cimd'
import { makeKey, newTenant } from './helpers'
import { approve, authorize, codeOf, exchange, newClient, newRequest, pkce } from './oauth'

afterEach(() => {
  vi.unstubAllGlobals()
  resetDocumentCache()
})

describe('redirectUriMatches', () => {
  const reg = ['http://127.0.0.1/callback', 'http://localhost:33418/cb?x=1', 'http://[::1]/callback', 'https://app.example.com/cb']
  it.each([
    ['the exact URI', 'https://app.example.com/cb'],
    ['127.0.0.1 with a port the registration does not name', 'http://127.0.0.1:51234/callback'],
    ['127.0.0.1 without a port', 'http://127.0.0.1/callback'],
    ['localhost on another port, same path and query', 'http://localhost:1/cb?x=1'],
    ['localhost without the registered port', 'http://localhost/cb?x=1'],
    ['[::1] with a port', 'http://[::1]:8080/callback'],
  ])('matches: %s', (_w, u) => expect(redirectUriMatches(reg, u)).toBe(true))
  it.each([
    ['a non-loopback URI on another port', 'https://app.example.com:8443/cb'],
    ['a non-loopback http URI', 'http://app.example.com/cb'],
    ['another path', 'http://127.0.0.1:51234/other'],
    ['a longer path', 'http://127.0.0.1:51234/callback/x'],
    ['another query', 'http://localhost:1/cb?x=2'],
    ['a query added', 'http://127.0.0.1:5/callback?code=x'],
    ['another loopback host than registered', 'http://localhost:5/callback'],
    ['127.0.0.1 registered, [::1] requested on a path only 127 has', 'http://[::1]:5/cb?x=1'],
    ['https on loopback (not registered)', 'https://127.0.0.1:5/callback'],
    ['a host that starts like a loopback one', 'http://127.0.0.1.evil.example:5/callback'],
    ['user information', 'http://evil@127.0.0.1:5/callback'],
    ['an upper-case host', 'http://LOCALHOST:5/cb?x=1'],
    ['a fragment', 'http://127.0.0.1:5/callback#x'],
    ['a port of six digits', 'http://127.0.0.1:123456/callback'],
    ['another 127/8 address', 'http://127.0.0.2:5/callback'],
  ])('does not match: %s', (_w, u) => expect(redirectUriMatches(reg, u)).toBe(false))
  it('a registered non-loopback URI never lends its path to a loopback request', () => {
    expect(redirectUriMatches(['https://app.example.com/callback'], 'http://127.0.0.1:5/callback')).toBe(false)
  })
})

const person = async () => {
  const { admin } = await newTenant('loop')
  return (await makeKey(admin, ['admin', ...OAUTH_SCOPES])).key
}

describe('through the authorization server', () => {
  it('a client registered with a portless loopback URI connects on the port it listens on, and the code is bound to that exact URI', async () => {
    const key = await person()
    const client = await newClient({ redirect_uris: ['http://127.0.0.1/callback'] })
    const { verifier, challenge } = await pkce()
    const at = 'http://127.0.0.1:51234/callback'
    const { res, handle } = await authorize(client, challenge, { redirect: at, scope: 'read' })
    expect(res.status).toBe(200)
    const ap = await approve(key, handle!)
    expect(ap.status).toBe(201)
    expect(ap.body.redirect.startsWith(`${at}?`)).toBe(true)
    const { code } = codeOf(ap.body.redirect)
    // Another port at the token endpoint is another URI: refused, as any mismatch is.
    expect((await exchange(client, code, verifier, { redirect_uri: 'http://127.0.0.1:51235/callback' })).status).toBe(400)
    const second = await newRequest(client, { redirect: at, scope: 'read' })
    const ap2 = await approve(key, second.handle!)
    expect((await exchange(client, codeOf(ap2.body.redirect).code, second.verifier, { redirect_uri: at })).status).toBe(200)
  })

  it.each([
    ['a non-loopback URI on another port', 'https://app.example.com/cb', 'https://app.example.com:8443/cb'],
    ['a loopback URI on another path', 'http://127.0.0.1/callback', 'http://127.0.0.1:5/other'],
    ['another loopback host', 'http://127.0.0.1/callback', 'http://localhost:5/callback'],
    ['a port the URL parser refuses', 'http://127.0.0.1/callback', 'http://127.0.0.1:99999/callback'],
  ])('refused at the page, never redirected: %s', async (_w, registered, requested) => {
    const client = await newClient({ redirect_uris: [registered] })
    const { challenge } = await pkce()
    const { res, handle } = await authorize(client, challenge, { redirect: requested })
    expect(res.status).toBe(400)
    expect(res.headers.get('Location')).toBeNull()
    expect(handle).toBeNull()
  })

  it('Claude Code\'s published document (http://localhost/callback, no port) connects on a random port', async () => {
    const id = 'https://claude.ai/oauth/claude-code-client-metadata'
    const doc = {
      client_id: id,
      client_name: 'Claude Code',
      client_uri: 'https://claude.ai',
      redirect_uris: ['http://localhost/callback', 'http://127.0.0.1/callback'],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }
    const f = vi.fn(async () => new Response(JSON.stringify(doc), { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', f)
    const key = await person()
    const { verifier, challenge } = await pkce()
    const at = 'http://localhost:61002/callback'
    const { res, handle } = await authorize(id, challenge, { redirect: at, scope: 'read' })
    expect(res.status).toBe(200)
    const ap = await approve(key, handle!)
    expect(ap.status).toBe(201)
    expect((await exchange(id, codeOf(ap.body.redirect).code, verifier, { redirect_uri: at })).status).toBe(200)
    expect(f).toHaveBeenCalledTimes(1)
  })
})
