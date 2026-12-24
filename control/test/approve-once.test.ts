/**
 * One approval per request (decision D107, contracts/oauth.ts at `OAuthApproveAnswer`): a request is known by its application and its PKCE
 * challenge. Approved again while its code is unused, the second grant takes the first one's place; once the
 * code was used, it is refused, also when its grant has ended since. A page pressed twice, open twice or retried after a lost answer never leaves
 * two grants that act.
 */
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { OAUTH_LIFETIMES, OAUTH_SCOPES } from '../../contracts/oauth'
import { decodeRequest } from '../src/oauth'
import { get, makeKey, newTenant, post, stubOf } from './helpers'
import { approve, authorize, codeOf, exchange, introspect, newClient, pkce, revokeAtServer } from './oauth'

const personKey = async (admin: string, scopes: readonly string[] = ['admin', ...OAUTH_SCOPES]) => (await makeKey(admin, [...scopes])).key
const sql = (tenant: string, q: string, ...b: SqlStorageValue[]) => runInDurableObject(stubOf(tenant), (_i, s) => s.storage.sql.exec(q, ...b).toArray())

async function request(scope = 'read dashboards:read') {
  const client = await newClient()
  const { verifier, challenge } = await pkce()
  const { handle } = await authorize(client, challenge, { scope })
  return { client, verifier, handle: handle! }
}

const decodeRequestOf = (handle: string) => ({ challenge: decodeRequest(handle)!.code_challenge })

describe('one approval per request', () => {
  it('approved twice before the code is used: the second takes the first one\'s place, and only the second works', async () => {
    const { tenant, admin } = await newTenant('once')
    const person = await personKey(admin)
    const { client, verifier, handle } = await request()
    const one = await approve(person, handle)
    const two = await approve(person, handle, { scopes: ['read'] })
    expect([one.status, two.status]).toEqual([201, 201])
    expect(two.body.warnings.join(' ')).toContain('That approval has ended; this one takes its place.')
    expect(one.body.warnings.join(' ')).not.toContain('takes its place')

    const first = (await get(admin, `/oauth/grants/${one.body.grant.id}`)).body.grant
    expect(first).toMatchObject({ status: 'revoked', revokeReason: 'replaced', key: null })
    expect((await get(admin, '/oauth/grants')).body.items.map((g: { id: string }) => g.id)).toEqual([two.body.grant.id])
    // The first code is dead, and trying it ends nothing.
    expect((await exchange(client, codeOf(one.body.redirect).code, verifier)).body.error).toBe('invalid_grant')
    const tok = await exchange(client, codeOf(two.body.redirect).code, verifier)
    expect(tok.status).toBe(200)
    expect(await introspect(tenant, tok.body.access_token)).toMatchObject({ status: 'active', scopes: ['read'] })
    // One mutation, one audit entry, which names the grant that gave way; its key is gone everywhere.
    const audit = await sql(tenant, "SELECT action, target_id, after FROM audit WHERE tenant = ? AND target_type = 'oauth-grant' ORDER BY rowid", tenant)
    expect(audit.map((a) => [a.action, a.target_id])).toEqual([['oauth.grant.approve', one.body.grant.id], ['oauth.grant.approve', two.body.grant.id]])
    expect(JSON.parse(audit[1]!.after as string).replacedGrant).toMatchObject({ id: one.body.grant.id, scopes: ['read', 'dashboards:read'] })
    expect(JSON.parse(audit[0]!.after as string)).not.toHaveProperty('replacedGrant')
    expect(await sql(tenant, "SELECT name FROM keys WHERE tenant = ? AND name LIKE 'oauth:%'", tenant)).toEqual([{ name: `oauth:${two.body.grant.id}` }])
  })

  it('once the application took the code, approving again is refused and changes nothing, a dry run included', async () => {
    const { tenant, admin } = await newTenant('once')
    const person = await personKey(admin)
    const { client, verifier, handle } = await request()
    const ap = await approve(person, handle)
    const tok = await exchange(client, codeOf(ap.body.redirect).code, verifier)
    expect(tok.status).toBe(200)
    for (const extra of [{}, { dryRun: true }, { scopes: ['read'] }]) {
      const again = await approve(person, handle, extra)
      expect(again.status).toBe(409)
      expect(again.body).toMatchObject({ code: 'already-approved', grant: ap.body.grant.id })
    }
    expect(await introspect(tenant, tok.body.access_token)).toMatchObject({ status: 'active' })
    expect((await get(admin, '/oauth/grants')).body.items).toHaveLength(1)
  })

  it('ending the grant does not make its request good again: an admin, the application, or a code presented twice', async () => {
    const { tenant, admin } = await newTenant('once')
    const person = await personKey(admin)
    const ways: [string, (g: { id: string; client: string; refresh: string; code: string; verifier: string }) => Promise<unknown>][] = [
      ['an admin', ({ id }) => post(admin, `/oauth/grants/${id}/revoke`)],
      ['the application', ({ client, refresh }) => revokeAtServer(client, refresh)],
      ['its code presented twice', ({ client, code, verifier }) => exchange(client, code, verifier)],
    ]
    for (const [what, end] of ways) {
      const { client, verifier, handle } = await request()
      const ap = await approve(person, handle)
      const code = codeOf(ap.body.redirect).code
      const tok = await exchange(client, code, verifier)
      expect(tok.status).toBe(200)
      await end({ id: ap.body.grant.id, client, refresh: tok.body.refresh_token, code, verifier })
      expect((await get(admin, `/oauth/grants/${ap.body.grant.id}`)).body.grant.status, what).toBe('revoked')
      for (const extra of [{}, { dryRun: true }]) expect((await approve(person, handle, extra)).body, what).toMatchObject({ status: 409, code: 'already-approved', grant: ap.body.grant.id })
    }
    expect((await get(admin, '/oauth/grants')).body.items).toEqual([])
    // What is kept of each is the record of the approval, not what its code opened.
    const kept = await sql(tenant, 'SELECT used_at, sealed, expires_at FROM oauth_codes WHERE tenant = ?', tenant)
    expect(kept).toHaveLength(ways.length)
    for (const c of kept) {
      expect(c.sealed).toBe('')
      expect(c.used_at).not.toBeNull()
      expect((c.expires_at as number) - Date.now()).toBeLessThanOrEqual(OAUTH_LIFETIMES.codeSeconds * 1000)
    }
  })

  it('is one application\'s: a request of another one with the same challenge is another request, and neither ends the other', async () => {
    const { admin } = await newTenant('once')
    const person = await personKey(admin)
    const { client, verifier, handle } = await request('read')
    const { challenge } = decodeRequestOf(handle)
    const other = (await authorize(await newClient(), challenge, { scope: 'read' })).handle!
    const one = await approve(person, handle)
    const two = await approve(person, other)
    expect([one.status, two.status]).toEqual([201, 201])
    expect(two.body.warnings.join(' ')).not.toContain('takes its place')
    expect((await get(admin, '/oauth/grants')).body.items.map((g: { id: string }) => g.id).sort()).toEqual([one.body.grant.id, two.body.grant.id].sort())
    expect((await exchange(client, codeOf(one.body.redirect).code, verifier)).status).toBe(200)
    // Used by the first, it is still the second one's to approve again.
    const again = await approve(person, other)
    expect([again.status, again.body.grant.id === two.body.grant.id]).toEqual([201, false])
    expect((await approve(person, handle)).body).toMatchObject({ code: 'already-approved', grant: one.body.grant.id })
  })

  it('an application that is no longer known here is not taken for another one', async () => {
    const { tenant, admin } = await newTenant('once')
    const person = await personKey(admin)
    const { client, verifier, handle } = await request('read')
    const ap = await approve(person, handle)
    expect((await exchange(client, codeOf(ap.body.redirect).code, verifier)).status).toBe(200)
    await post(admin, `/oauth/grants/${ap.body.grant.id}/revoke`)
    await sql(tenant, 'DELETE FROM oauth_clients WHERE tenant = ?', tenant)
    expect((await approve(person, handle)).body.code).toBe('already-approved')
  })

  it('a dry run and a refused approval leave the first approval as it was', async () => {
    const { admin } = await newTenant('once')
    const person = await personKey(admin)
    const bare = await personKey(admin, ['admin'])
    const { client, verifier, handle } = await request('read')
    const ap = await approve(person, handle)
    expect((await approve(person, handle, { dryRun: true })).status).toBe(201)
    // An admin key without `read` can grant none of it: refused, after the check that would have ended the first.
    expect((await approve(bare, handle)).body.code).toBe('nothing-to-grant')
    expect((await get(admin, `/oauth/grants/${ap.body.grant.id}`)).body.grant.status).toBe('live')
    expect((await exchange(client, codeOf(ap.body.redirect).code, verifier)).status).toBe(200)
  })

  it('is kept per tenant: the same request approved in another tenant touches neither', async () => {
    const [a, b] = [await newTenant('once-a'), await newTenant('once-b')]
    const { client, verifier, handle } = await request('read')
    const inA = await approve(await personKey(a.admin), handle)
    const inB = await approve(await personKey(b.admin), handle)
    expect([inA.status, inB.status]).toEqual([201, 201])
    expect((await get(a.admin, `/oauth/grants/${inA.body.grant.id}`)).body.grant.status).toBe('live')
    expect((await exchange(client, codeOf(inA.body.redirect).code, verifier)).status).toBe(200)
    expect((await get(b.admin, `/oauth/grants/${inB.body.grant.id}`)).body.grant.status).toBe('live')
  })

  it('two requests of one application are two: approving the second leaves the first', async () => {
    const { admin } = await newTenant('once')
    const person = await personKey(admin)
    const client = await newClient()
    const grants: string[] = []
    for (let i = 0; i < 2; i++) {
      const { challenge } = await pkce()
      grants.push((await approve(person, (await authorize(client, challenge, { scope: 'read' })).handle!)).body.grant.id)
    }
    expect((await get(admin, '/oauth/grants')).body.items.map((g: { id: string }) => g.id).sort()).toEqual([...grants].sort())
  })
})

