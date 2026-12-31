/**
 * D102: a resource per host the gateway serves. vis.bitcru.sh is production's alias (D75; the test
 * environment sets VIZ_HOST_ALIASES as production's, vitest.config.ts), so the authorization server
 * issues tokens for https://vis.bitcru.sh/mcp as well as https://viz.bitcru.sh/mcp, under the one
 * issuer, and each token is good only at the address it was issued for.
 */
import { env } from 'cloudflare:workers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runInDurableObject } from 'cloudflare:test'
import { ALIAS_GRANTS_NOT_BEFORE_MS, OAUTH_SCOPES } from '../../contracts/oauth'
import { oauthConfig, servedResource } from '../src/oauth'
import { makeKey, newTenant, stubOf } from './helpers'
import { ORIGIN, RESOURCE, approve, authorize, codeOf, exchange, introspect, newClient, newRequest, oauthFetch, pkce, refresh } from './oauth'

const ALIAS = 'https://vis.bitcru.sh/mcp'

afterEach(() => vi.unstubAllGlobals())

describe('the configuration', () => {
  it('production\'s: the origin\'s resource first, then the alias\'s; one issuer', () => {
    const cfg = oauthConfig(env)
    expect(cfg.issuer).toBe(ORIGIN)
    expect(cfg.resource).toBe(RESOURCE)
    expect(cfg.resources).toEqual([RESOURCE, ALIAS])
    expect(cfg.hosts).toEqual(['viz.bitcru.sh', 'vis.bitcru.sh'])
  })
  it('a stage\'s (no alias), and an unreadable list, serve the origin\'s resource only', () => {
    for (const v of ['[]', undefined, 'not json', '[{"host":"vis.bitcru.sh"}]', '[{"host":"VIS.bitcru.sh","deprecated":1}]', '{"host":"vis.bitcru.sh","deprecated":1}']) {
      expect(oauthConfig({ ...env, VIZ_HOST_ALIASES: v }).resources, String(v)).toEqual([RESOURCE])
    }
  })
  it('servedResource: case of scheme and host does not matter, the path does; the configured spelling is kept', () => {
    const cfg = oauthConfig(env)
    expect(servedResource(cfg, 'HTTPS://VIS.BITCRU.SH/mcp')).toBe(ALIAS)
    expect(servedResource(cfg, `${ALIAS}/`)).toBe(ALIAS)
    expect(servedResource(cfg, 'https://vis.bitcru.sh/MCP')).toBeNull()
    expect(servedResource(cfg, 'https://vis.bitcru.sh/mcp/x')).toBeNull()
    expect(servedResource(cfg, 'https://vis.bitcru.sh')).toBeNull()
    expect(servedResource(cfg, 'https://evil.example/mcp')).toBeNull()
    expect(servedResource(cfg, 'http://vis.bitcru.sh/mcp')).toBeNull()
  })
})

const person = async () => {
  const t = await newTenant('alias')
  return { ...t, key: (await makeKey(t.admin, ['admin', ...OAUTH_SCOPES])).key }
}

describe('a client that connects through the alias', () => {
  it('gets a grant and tokens for the alias\'s resource, good there and refused (audience) at the origin\'s, and the other way round', async () => {
    const p = await person()
    const client = await newClient()
    const { verifier, challenge } = await pkce()
    const { res, handle } = await authorize(client, challenge, { resource: ALIAS, scope: 'read' })
    expect(res.status).toBe(200)
    expect(res.text).toMatch(new RegExp(`^Resource: +${ALIAS}$`, "m"))
    const ap = await approve(p.key, handle!)
    expect(ap.status).toBe(201)
    expect(ap.body.grant.resource).toBe(ALIAS)
    // At the token endpoint, the resource must be the grant's (RFC 8707 §2.2).
    expect((await exchange(client, codeOf(ap.body.redirect).code, verifier, { resource: RESOURCE })).body).toMatchObject({ error: 'invalid_target' })
    const second = await newRequest(client, { resource: ALIAS, scope: 'read' })
    const ap2 = await approve(p.key, second.handle!)
    const tok = await exchange(client, codeOf(ap2.body.redirect).code, second.verifier, { resource: ALIAS })
    expect(tok.status).toBe(200)
    expect(await introspect(p.tenant, tok.body.access_token, ALIAS)).toMatchObject({ status: 'active' })
    expect(await introspect(p.tenant, tok.body.access_token, RESOURCE)).toEqual({ v: 1, status: 'inactive', reason: 'audience' })
    expect((await refresh(client, tok.body.refresh_token, { resource: RESOURCE })).body).toMatchObject({ error: 'invalid_target' })
    const again = await refresh(client, tok.body.refresh_token, { resource: ALIAS })
    expect(again.status).toBe(200)
    expect(await introspect(p.tenant, again.body.access_token, ALIAS)).toMatchObject({ status: 'active' })

    // The origin's: as before, and not good at the alias.
    const third = await newRequest(client, { scope: 'read' })
    const ap3 = await approve(p.key, third.handle!)
    expect(ap3.body.grant.resource).toBe(RESOURCE)
    const tok3 = await exchange(client, codeOf(ap3.body.redirect).code, third.verifier)
    expect(await introspect(p.tenant, tok3.body.access_token, RESOURCE)).toMatchObject({ status: 'active' })
    expect(await introspect(p.tenant, tok3.body.access_token, ALIAS)).toEqual({ v: 1, status: 'inactive', reason: 'audience' })
  })

  it('a grant for the alias created before ALIAS_GRANTS_NOT_BEFORE_MS (one from before D75, when vis was the origin) stays refused (review A5)', async () => {
    const p = await person()
    const client = await newClient()
    const { verifier, challenge } = await pkce()
    const ap = await approve(p.key, (await authorize(client, challenge, { resource: ALIAS, scope: 'read' })).handle!)
    const tok = await exchange(client, codeOf(ap.body.redirect).code, verifier, { resource: ALIAS })
    expect(tok.status).toBe(200)
    expect(await introspect(p.tenant, tok.body.access_token, ALIAS)).toMatchObject({ status: 'active' })
    const backdate = (at: number) => runInDurableObject(stubOf(p.tenant), (_i, s) => void s.storage.sql.exec('UPDATE oauth_grants SET created_at = ? WHERE tenant = ? AND id = ?', at, p.tenant, ap.body.grant.id))
    await backdate(ALIAS_GRANTS_NOT_BEFORE_MS - 1)
    expect(await introspect(p.tenant, tok.body.access_token, ALIAS)).toEqual({ v: 1, status: 'inactive', reason: 'audience' })
    // At the cutoff exactly it is honoured (introspection lists nothing as dead, so the same token serves).
    await backdate(ALIAS_GRANTS_NOT_BEFORE_MS)
    expect(await introspect(p.tenant, tok.body.access_token, ALIAS)).toMatchObject({ status: 'active' })
    expect((await refresh(client, tok.body.refresh_token, { resource: ALIAS })).status).toBe(200)
    // One millisecond before, the refresh is invalid_grant: dead for good, so the gateway lists the
    // token dead (contracts/oauth.ts), and the client is sent to authorize anew.
    const second = await newRequest(client, { resource: ALIAS, scope: 'read' })
    const ap2 = await approve(p.key, second.handle!)
    const tok2 = await exchange(client, codeOf(ap2.body.redirect).code, second.verifier, { resource: ALIAS })
    await runInDurableObject(stubOf(p.tenant), (_i, s) => void s.storage.sql.exec('UPDATE oauth_grants SET created_at = ? WHERE tenant = ? AND id = ?', ALIAS_GRANTS_NOT_BEFORE_MS - 1, p.tenant, ap2.body.grant.id))
    expect((await refresh(client, tok2.body.refresh_token, { resource: ALIAS })).body).toMatchObject({ error: 'invalid_grant' })
  })

  it('a code approved for the alias before the cutoff is not exchanged (round 2, B5: N20)', async () => {
    const p = await person()
    const client = await newClient()
    const { verifier, challenge } = await pkce()
    const ap = await approve(p.key, (await authorize(client, challenge, { resource: ALIAS, scope: 'read' })).handle!)
    // The code's grant as one approved a millisecond before the cutoff (codes live 12 minutes, so
    // only a stepped clock reaches this today).
    await runInDurableObject(stubOf(p.tenant), (_i, s) => void s.storage.sql.exec('UPDATE oauth_grants SET created_at = ? WHERE tenant = ? AND id = ?', ALIAS_GRANTS_NOT_BEFORE_MS - 1, p.tenant, ap.body.grant.id))
    const tok = await exchange(client, codeOf(ap.body.redirect).code, verifier, { resource: ALIAS })
    expect(tok.status).toBe(400)
    expect(tok.body).toMatchObject({ error: 'invalid_grant' })
  })

  it('an origin grant is not subject to the cutoff', async () => {
    const p = await person()
    const client = await newClient()
    const { verifier, challenge } = await pkce()
    const ap = await approve(p.key, (await authorize(client, challenge, { scope: 'read' })).handle!)
    const tok = await exchange(client, codeOf(ap.body.redirect).code, verifier)
    await runInDurableObject(stubOf(p.tenant), (_i, s) => void s.storage.sql.exec('UPDATE oauth_grants SET created_at = 1 WHERE tenant = ? AND id = ?', p.tenant, ap.body.grant.id))
    expect(await introspect(p.tenant, tok.body.access_token, RESOURCE)).toMatchObject({ status: 'active' })
    expect((await refresh(client, tok.body.refresh_token)).status).toBe(200)
  })

  it('a resource that is neither is invalid_target, named in the error link, and nothing is stored', async () => {
    const client = await newClient()
    const { challenge } = await pkce()
    for (const r of ['https://evil.example/mcp', 'https://vis.bitcru.sh/other', 'https://vis.bitcru.sh']) {
      const { res, handle } = await authorize(client, challenge, { resource: r })
      expect(res.status, r).toBe(400)
      expect(res.text).toContain('invalid_target')
      expect(handle).toBeNull()
    }
  })

  it('the metadata names one issuer whichever host it is asked at (the gateway forwards both)', async () => {
    const r = await oauthFetch('/.well-known/oauth-authorization-server')
    expect(r.body.issuer).toBe(ORIGIN)
  })

  it('a client id URL on the alias host is this server: refused, never fetched', async () => {
    const f = vi.fn(async () => new Response('{}', { headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', f)
    const { challenge } = await pkce()
    const { res } = await authorize('https://vis.bitcru.sh/oauth/client.json', challenge)
    expect(res.status).toBe(400)
    expect(f).not.toHaveBeenCalled()
  })
})
