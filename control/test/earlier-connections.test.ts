/**
 * An application that signs in again gets a new grant, and the one it had stays until somebody ends it (decision D107,
 * contracts/oauth.ts, `earlier` and `ends`). The approval says which connections the application has by the same
 * approver, and ends the ones it is given, in one transaction with the new grant.
 */
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { OAUTH_LIMITS, OAUTH_SCOPES } from '../../contracts/oauth'
import { get, makeKey, newTenant, stubOf } from './helpers'
import { RESOURCE, approve, codeOf, connect, exchange, introspect, newClient, newRequest, refresh, revokeAtServer } from './oauth'

const personKey = async (admin: string) => (await makeKey(admin, ['admin', ...OAUTH_SCOPES])).key
const sql = (tenant: string, q: string, ...b: SqlStorageValue[]) => runInDurableObject(stubOf(tenant), (_i, s) => s.storage.sql.exec(q, ...b).toArray())
const ids = (list: { grant: string }[]) => list.map((x) => x.grant)
const live = async (admin: string) => ((await get(admin, '/oauth/grants')).body.items as { id: string }[]).map((g) => g.id).sort()

describe('an application that signs in again', () => {
  it('the approval names its earlier connections, and leaves them when it is not told otherwise', async () => {
    const { tenant, admin } = await newTenant('earlier')
    const dana = await personKey(admin)
    const one = await connect(dana)
    const two = await connect(dana, { client: one.clientId })
    expect(two.approval).toMatchObject({ earlier: [{ grant: one.grant.id, approvedAt: one.grant.createdAt }], ended: [] })
    expect(Date.parse(two.approval.earlier[0].lastUsedAt)).toBeGreaterThanOrEqual(Date.parse(one.grant.createdAt))
    expect(two.approval.warnings.at(-1)).toContain('that stay: 1.')

    const { handle } = await newRequest(one.clientId)
    const dry = await approve(dana, handle!, { dryRun: true })
    expect(ids(dry.body.earlier)).toEqual([two.grant.id, one.grant.id]) // the newest first
    for (const c of [one, two]) expect(await introspect(tenant, c.access)).toMatchObject({ status: 'active' })
    expect(one.approval).toMatchObject({ earlier: [], ended: [] })
    expect(one.approval.warnings.join(' ')).not.toContain('Earlier connections')
  })

  it('the ones it names end with the approval, in one transaction and one audit entry; the others stay', async () => {
    const { tenant, admin } = await newTenant('earlier')
    const dana = await personKey(admin)
    const one = await connect(dana)
    const two = await connect(dana, { client: one.clientId })
    const { handle, verifier } = await newRequest(one.clientId)

    const dry = await approve(dana, handle!, { dryRun: true, ends: [one.grant.id] })
    expect([ids(dry.body.earlier), ids(dry.body.ended)]).toEqual([[two.grant.id], [one.grant.id]])
    expect(await introspect(tenant, one.access), 'a dry run ends nothing').toMatchObject({ status: 'active' })

    const ap = await approve(dana, handle!, { ends: [one.grant.id, one.grant.id] })
    expect(ap.status).toBe(201)
    expect([ids(ap.body.earlier), ids(ap.body.ended)]).toEqual([[two.grant.id], [one.grant.id]])
    expect(ap.body.warnings).toContain('Earlier connections of this application that end with this approval: 1.')
    expect((await get(admin, `/oauth/grants/${one.grant.id}`)).body.grant).toMatchObject({ status: 'revoked', revokeReason: 'person', key: null })
    expect(await introspect(tenant, one.access)).toMatchObject({ status: 'inactive' })
    expect((await refresh(one.clientId, one.refresh)).body.error).toBe('invalid_grant')
    expect(await introspect(tenant, two.access)).toMatchObject({ status: 'active' })
    expect((await exchange(one.clientId, codeOf(ap.body.redirect).code, verifier)).status).toBe(200)
    expect(await live(admin)).toEqual([two.grant.id, ap.body.grant.id].sort())
    const audit = await sql(tenant, "SELECT action, target_id, after FROM audit WHERE tenant = ? AND target_type = 'oauth-grant' ORDER BY rowid", tenant)
    expect(audit.map((a) => [a.action, a.target_id])).toEqual([one, two, { grant: ap.body.grant }].map((c) => ['oauth.grant.approve', c.grant.id]))
    expect(JSON.parse(audit[2]!.after as string).endedGrants).toEqual([{ id: one.grant.id, scopes: one.grant.scopes, createdAt: one.grant.createdAt }])
    expect(JSON.parse(audit[1]!.after as string)).not.toHaveProperty('endedGrants')
    expect(await sql(tenant, "SELECT name FROM keys WHERE tenant = ? AND name = ?", tenant, `oauth:${one.grant.id}`)).toEqual([])
  })

  it('another application\'s, another person\'s and one still being made are not listed and cannot be ended here: refused, and nothing approved', async () => {
    const [{ tenant, admin }, elsewhere] = [await newTenant('earlier'), await newTenant('earlier-b')]
    const [dana, lee] = [await personKey(admin), await personKey(admin)]
    const app = await newClient()
    const other = await connect(dana) // another application, by the same key
    const lees = await connect(lee, { client: app }) // the same application, by another key
    const abroad = await connect(await personKey(elsewhere.admin), { client: app }) // the same application in another tenant
    const pending = (await approve(dana, (await newRequest(app)).handle!)).body.grant // its code was not taken
    const before = await live(admin)
    const { handle } = await newRequest(app)
    expect((await approve(dana, handle!, { dryRun: true })).body.earlier).toEqual([])
    for (const ends of [[other.grant.id], [lees.grant.id], [abroad.grant.id], [pending.id], ['g_unknown'], 'all', [1], { 0: other.grant.id }]) {
      const r = await approve(dana, handle!, { ends })
      expect([r.status, r.body.code, r.body.field], JSON.stringify(ends)).toEqual([422, 'invalid', 'ends'])
    }
    expect(await live(admin)).toEqual(before)
    for (const c of [other, lees]) expect(await introspect(tenant, c.access)).toMatchObject({ status: 'active' })
    expect(await introspect(elsewhere.tenant, abroad.access)).toMatchObject({ status: 'active' })
  })

  it('one that ended since it was shown is passed over: some applications end their own first', async () => {
    const { admin } = await newTenant('earlier')
    const dana = await personKey(admin)
    const one = await connect(dana)
    const { handle } = await newRequest(one.clientId)
    expect(ids((await approve(dana, handle!, { dryRun: true })).body.earlier)).toEqual([one.grant.id])
    expect((await revokeAtServer(one.clientId, one.refresh)).status).toBe(200)
    const ap = await approve(dana, handle!, { ends: [one.grant.id] })
    expect(ap.status).toBe(201)
    expect(ap.body).toMatchObject({ earlier: [], ended: [] })
    expect((await get(admin, `/oauth/grants/${one.grant.id}`)).body.grant.revokeReason).toBe('client')
  })

  it('a tenant with no room for another grant can approve by ending one', async () => {
    const { tenant, admin } = await newTenant('earlier')
    const dana = await personKey(admin)
    const one = await connect(dana)
    await runInDurableObject(stubOf(tenant), (_i, s) => {
      for (let i = 1; i < OAUTH_LIMITS.liveGrantsPerTenant; i++) s.storage.sql.exec("INSERT INTO oauth_grants (tenant, id, client, scopes, resource, key, created_at, created_by, expires_at) VALUES (?, ?, 'c_x', '[]', ?, NULL, 0, '{}', ?)", tenant, `g_fill${i}`, RESOURCE, Date.now() + 86_400_000)
    })
    const { handle } = await newRequest(one.clientId)
    expect((await approve(dana, handle!)).body.code).toBe('too-many-grants')
    expect((await approve(dana, handle!, { ends: [one.grant.id] })).status).toBe(201)
  })
})
