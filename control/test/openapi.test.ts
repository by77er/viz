import { describe, expect, it } from 'vitest'
import published from '../openapi.json'
import { buildOpenApi } from '../src/openapi'
import { TARGET_TYPES } from '../src/ops-audit'
import { PREFIX, ROUTES, SCOPES, parametersOf } from '../src/routes'
import { contractProblems } from '../../e2e/lib/contract.mjs'
import { dashboardSchema } from '../../dashboard/src/schema.ts'
import { get, newTenant } from './helpers' // before ops-settings: that one and the tenant object import each other
import { LIMIT_KEYS } from '../src/ops-settings'

const doc = published as any
const documented = Object.entries(doc.paths as Record<string, Record<string, any>>).flatMap(([path, methods]) => Object.entries(methods).map(([method, op]) => ({ key: `${method.toUpperCase()} ${path}`, path, op })))

describe('OpenAPI', () => {
  it('openapi.json is what src/openapi.ts generates (run `npm run gen:openapi` if this fails)', () => {
    expect(doc).toEqual(buildOpenApi())
    expect(doc.openapi).toBe('3.1.0')
  })

  it('every route is documented and everything documented is a route', () => {
    const routes = ROUTES.map((r) => `${r.method} ${PREFIX}${r.path}`).sort()
    const docs = documented.map((d) => d.key).sort()
    expect(docs.filter((d) => !routes.includes(d)), 'documented but not a route').toEqual([])
    expect(routes.filter((r) => !docs.includes(r)), 'a route without documentation').toEqual([])
    expect(new Set(routes).size).toBe(routes.length)
  })

  it('scopes, path parameters, dryRun and error responses in the document match the handlers', () => {
    for (const r of ROUTES) {
      const op = doc.paths[`${PREFIX}${r.path}`][r.method.toLowerCase()]
      expect([...op['x-scopes']].sort(), `${r.method} ${r.path} scopes`).toEqual([...r.scopes].sort())
      expect(op.security).toEqual([{ apiKey: op['x-scopes'] }])
      const inPath = (op.parameters ?? []).filter((p: any) => p.in === 'path').map((p: any) => p.name)
      expect(inPath, `${r.method} ${r.path} parameters`).toEqual([...r.path.matchAll(/\{([a-z]+)\}/g)].map((m) => m[1]))
      const inQuery = (op.parameters ?? []).filter((p: any) => p.in === 'query').map((p: any) => p.name)
      expect(inQuery.sort(), `${r.method} ${r.path} query`).toEqual(parametersOf(r).map((p) => p.replace('*', '{name}')).sort())
      // no operation takes a tenant, anywhere
      for (const p of op.parameters ?? []) expect(p.name.toLowerCase()).not.toContain('tenant')
      expect(Object.keys(op.requestBody?.content['application/json'].schema.properties ?? {})).not.toContain('tenant')
      // every mutation documents dryRun; no read does
      const bodyProps = Object.keys(op.requestBody?.content['application/json'].schema.properties ?? {})
      expect(bodyProps.includes('dryRun'), `${r.method} ${r.path} dryRun`).toBe(r.mutation)
      for (const status of ['400', '401', '403']) expect(op.responses[status].content['application/problem+json'].schema.$ref).toBe('#/components/schemas/Problem')
      expect(Object.keys(op.responses).some((s) => s.startsWith('2'))).toBe(true)
      expect(op.summary.length).toBeGreaterThan(5)
    }
    expect(doc.components.schemas.Scope.enum).toEqual([...SCOPES])
    expect(doc.paths[`${PREFIX}/audit`].get.parameters.find((p: any) => p.name === 'targetType').schema.enum).toEqual([...TARGET_TYPES])
    // every $ref resolves
    const refs = JSON.stringify(doc).match(/#\/components\/schemas\/[A-Za-z]+/g) ?? []
    for (const ref of refs) expect(doc.components.schemas[ref.split('/').pop()!], ref).toBeDefined()
    for (const f of ['code', 'detail', 'fix']) expect(doc.components.schemas.Problem.required).toContain(f)
  })

  it('describes a dashboard as the validator reads it, and the value of every section with the fields and ranges the code has', () => {
    const { schemas } = doc.components
    expect(Object.keys(schemas.DashboardSpec.properties).sort()).toEqual(Object.keys(dashboardSchema.properties).sort())
    for (const [name, def] of Object.entries(dashboardSchema.$defs)) expect(JSON.stringify(schemas[`Spec${name}`]).replaceAll('#/components/schemas/Spec', '#/$defs/'), name).toBe(JSON.stringify(def))
    expect(Object.fromEntries(Object.entries<any>(schemas.LimitSettings.properties).map(([k, v]) => [k, [v.minimum, v.maximum]]))).toEqual(LIMIT_KEYS)
    const values = ['GeneralSettings', 'RetentionSettings', 'LimitSettings', 'PoolSettings', 'NotificationSettings'].map((n) => ({ $ref: `#/components/schemas/${n}` }))
    expect(schemas.Setting.properties.value.anyOf).toEqual([...values, { type: 'null' }])
    for (const v of values) expect(schemas[v.$ref.split('/').pop()!].additionalProperties).toBe(false)
  })

  it('does not send a reader to a file or a decision of this repository', () => {
    expect(JSON.stringify(doc).match(/README|DESIGN|\bD\d+\b|contracts\/|\w+\.ts\b/g) ?? []).toEqual([])
  })

  it('a test that gets an answer the document does not describe fails', () => {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    const said = (json: unknown, status = 200) => contractProblems(doc, 'GET', `${PREFIX}/whoami`, {}, { status, headers, json })
    const me = { tenant: 't', subject: 'key:k', kind: 'key', name: null, scopes: ['read'], mayApply: false }
    expect(said(me)).toEqual([])
    expect(said({ ...me, more: 1 })).toEqual(['200: /more is not described'])
    expect(said({ ...me, scopes: ['nope'] })[0]).toContain('/scopes/0: not one of')
    expect(said(me, 418)).toEqual(['418 is not listed'])
  })

  it('is served, without a credential, at /api/v1/control/openapi.json', async () => {
    const res = await get(null, '/openapi.json')
    expect(res.status).toBe(200)
    expect(res.body).toEqual(doc)
    // and real responses have the documented required fields
    const t = await newTenant()
    const who = await get(t.admin, '/whoami')
    for (const f of doc.components.schemas.Identity.required) expect(who.body[f], f).toBeDefined()
    const keys = await get(t.admin, '/keys')
    for (const f of doc.components.schemas.Key.required) expect(keys.body.items[0][f], f).not.toBeUndefined()
    const problem = await get(t.admin, '/keys/nope')
    for (const f of doc.components.schemas.Problem.required) expect(problem.body[f], f).toBeDefined()
    const audit = await get(t.admin, '/audit')
    for (const f of doc.components.schemas.AuditEntry.required) expect(audit.body.items[0][f], f).toBeDefined()
    const settings = await get(t.admin, '/settings/limits')
    for (const f of doc.components.schemas.Setting.required) expect(settings.body[f], f).not.toBeUndefined()
  })
})
