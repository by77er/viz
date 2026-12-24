/**
 * A grant keeps the wording it was approved under (decision D107, contracts/oauth.ts `OAUTH_WORDS_VERSION`), so that no release can make an
 * earlier approval reach further than what the person read. Here a later release answers, whose words are the third wording.
 */
import { evictDurableObject, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it, vi } from 'vitest'
import { OAUTH_REQUEST_TYPE, OAUTH_SCOPES, OAUTH_SCOPE_WORDS } from '../../contracts/oauth'
import { decodeRequest, encodeRequest } from '../src/oauth'
import { makeKey, newTenant, stubOf } from './helpers'
import { approve, authorizeUrl, codeOf, connect, exchange, introspect, newClient, newRequest, oauthFetch, pkce, refresh } from './oauth'
import { dumpOf, replaceWith } from './storage'

vi.mock('../../contracts/oauth', async (original) => ({ ...(await original<typeof import('../../contracts/oauth')>()), OAUTH_WORDS_VERSION: 3 }))

const person = async (label: string) => {
  const { tenant, admin } = await newTenant(label)
  return { tenant, key: (await makeKey(admin, ['admin', ...OAUTH_SCOPES])).key }
}
/** What each of the tenant's grants was approved under. */
const versions = (tenant: string) => runInDurableObject(stubOf(tenant), (_i, s) => Object.fromEntries(s.storage.sql.exec('SELECT id, words_version FROM oauth_grants WHERE tenant = ?', tenant).toArray().map((r) => [r.id, r.words_version])))

describe('the wording of the scopes that a person approved', () => {
  it('is said with the request and in it, recorded with the grant, and told to the agent surface with every token', async () => {
    const { tenant, key } = await person('words')
    const client = await newClient()
    const { verifier, challenge } = await pkce()
    const facts = await oauthFetch(authorizeUrl(client, challenge, { scope: 'read' }), { headers: { Accept: OAUTH_REQUEST_TYPE } })
    expect(facts.body.words).toEqual(OAUTH_SCOPE_WORDS)
    expect(decodeRequest(facts.body.request)).toMatchObject({ words: 3 })
    const ap = await approve(key, facts.body.request)
    expect(await versions(tenant)).toEqual({ [ap.body.grant.id]: 3 })
    const tok = await exchange(client, codeOf(ap.body.redirect).code, verifier)
    expect(await introspect(tenant, tok.body.access_token)).toMatchObject({ status: 'active', wordsVersion: 3 })
  })

  it('is the one the person was shown, whatever the release that takes the approval says', async () => {
    const { tenant, key } = await person('words')
    const under = async (words: number | undefined) => {
      const { handle } = await newRequest(await newClient(), { scope: 'read' })
      const { words: _shown, ...request } = decodeRequest(handle)!
      const ap = await approve(key, encodeRequest(words === undefined ? request : { ...request, words }))
      expect(ap.status, ap.text).toBe(201)
      return (await versions(tenant))[ap.body.grant.id]
    }
    expect(await under(undefined), 'a release from before the version was written').toBe(1)
    expect(await under(2), 'the release before this one').toBe(2)
    expect(await under(9), 'a newer release, rolled back since: this one does not know its words').toBe(3)
  })

  it('a request whose wording is not a version is not one that this server made', async () => {
    const { key } = await person('words')
    const { handle } = await newRequest(await newClient(), { scope: 'read' })
    for (const words of [0, -1, 1.5, '3', null, Number.MAX_VALUE]) {
      expect((await approve(key, encodeRequest({ ...decodeRequest(handle)!, words: words as number }))).body, String(words)).toMatchObject({ status: 422, field: 'request' })
    }
  })

  it('stays with the grant when its tokens are renewed; approving the application again makes one under the current wording', async () => {
    const { tenant, key } = await person('words')
    const first = await connect(key, { scope: 'read' })
    await runInDurableObject(stubOf(tenant), (_i, s) => void s.storage.sql.exec('UPDATE oauth_grants SET words_version = 2 WHERE tenant = ?', tenant))
    const renewed = await refresh(first.clientId, first.refresh)
    expect(renewed.status, renewed.text).toBe(200)
    expect(await introspect(tenant, renewed.body.access_token)).toMatchObject({ status: 'active', wordsVersion: 2 })
    const second = await connect(key, { scope: 'read', client: first.clientId })
    expect(await introspect(tenant, second.access)).toMatchObject({ status: 'active', wordsVersion: 3 })
    expect(await introspect(tenant, renewed.body.access_token)).toMatchObject({ status: 'active', wordsVersion: 2 })
  })

  it('a grant from before the version was written was approved under the first wording, and goes on', async () => {
    const { tenant, key } = await person('words')
    const c = await connect(key, { scope: 'read' })
    // The storage as the release before left it: version 3, without the column.
    await runInDurableObject(stubOf(tenant), (_i, s) => {
      const now = dumpOf(s)
      const schema = now.schema.map((x) => (x.name === 'oauth_grants' ? { ...x, sql: x.sql.replace(', words_version INTEGER NOT NULL DEFAULT 1', '') } : x))
      replaceWith(s, { ...now, schema }, (table, { words_version, ...row }) => (table === 'viz_schema' ? { ...row, version: 3 } : row))
      expect(dumpOf(s).rows.oauth_grants![0]).not.toHaveProperty('words_version')
    })
    await evictDurableObject(stubOf(tenant))
    expect(await introspect(tenant, c.access)).toMatchObject({ status: 'active', wordsVersion: 1 })
    expect((await refresh(c.clientId, c.refresh)).status).toBe(200)
    expect(await versions(tenant)).toEqual({ [c.grant.id]: 1 })
  })
})
