/**
 * What a request asks for is read exactly or refused, on every route:
 *
 *   - a dry run is `true` or `false`, in the body or the query, and any other spelling changes
 *     nothing (contracts/dry-run.ts, the rule the monitors API has too); its answer says first that it
 *     was one, and names nothing that does not exist;
 *   - a query parameter the route does not take, or a value outside its list, is an error and not
 *     an answer that looks right;
 *   - a time is RFC 3339 with a zone.
 *
 * The first two walk the route table, so a new route cannot be left out.
 */
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { DRY_RUN_FIX, readDryRun } from '../../contracts/dry-run'
import { Problem } from '../src/errors'
import { TARGET_TYPES } from '../src/ops-audit'
import { ROUTES, parametersOf } from '../src/routes'
import { auditOf, call, createDashboard, example, get, makeKey, newTenant, post, stubOf } from './helpers'
import { authorize, connect, newClient, pkce } from './oauth'
import { dumpOf } from './storage'

type T = { tenant: string; admin: string }
const stored = (t: T) => runInDurableObject(stubOf(t.tenant), (_i, s) => JSON.stringify(dumpOf(s).rows))

const titled = (value: string) => [{ op: 'replace', path: '/metadata/title', value }]
const withQuery = (path: string, query: string) => (query ? `${path}?${query}` : path)
let n = 0
const dashboard = async (t: T) => {
  const id = `board_${++n}`
  return { id, revision: (await createDashboard(t.admin, id)).body.revision as string }
}
const proposal = async (t: T) => {
  const d = await dashboard(t)
  const res = await post(t.admin, `/dashboards/${d.id}/proposals`, { message: 'm', baseRevision: d.revision, ops: titled('Proposed') })
  return { ...d, proposal: res.body.proposal.id as string }
}

/** For every operation that writes: a request that would be carried out. */
const WRITES: Record<string, (t: T) => Promise<{ path: string; body: Record<string, unknown> }>> = {
  'keys.create': async () => ({ path: '/keys', body: { name: `key made ${++n}`, scopes: ['read'] } }),
  'keys.disable': async (t) => ({ path: `/keys/${(await makeKey(t.admin, ['read'])).id}/disable`, body: {} }),
  'keys.enable': async (t) => {
    const k = await makeKey(t.admin, ['read'])
    await post(t.admin, `/keys/${k.id}/disable`)
    return { path: `/keys/${k.id}/enable`, body: {} }
  },
  'keys.rotate': async (t) => ({ path: `/keys/${(await makeKey(t.admin, ['read'])).id}/rotate`, body: { overlapSeconds: 60 } }),
  'keys.delete': async (t) => ({ path: `/keys/${(await makeKey(t.admin, ['read'], { name: `to delete ${++n}` })).id}`, body: { confirmName: `to delete ${n}` } }),
  'dashboards.create': async () => ({ path: '/dashboards', body: { spec: example('service_red', `made_${++n}`) } }),
  'dashboards.patch': async (t) => {
    const d = await dashboard(t)
    return { path: `/dashboards/${d.id}`, body: { ops: titled('Changed'), baseRevision: d.revision } }
  },
  'dashboards.delete': async (t) => ({ path: `/dashboards/${(await dashboard(t)).id}`, body: {} }),
  'dashboards.restore': async (t) => {
    const d = await dashboard(t)
    await call(t.admin, 'DELETE', `/dashboards/${d.id}`)
    return { path: `/dashboards/${d.id}/restore`, body: {} }
  },
  'dashboards.setOwner': async (t) => ({ path: `/dashboards/${(await dashboard(t)).id}/owner`, body: { owner: 'payments' } }),
  'revisions.revert': async (t) => {
    const d = await dashboard(t)
    const second = await call(t.admin, 'PATCH', `/dashboards/${d.id}`, { ops: titled('Second'), baseRevision: d.revision })
    return { path: `/dashboards/${d.id}/revisions/1/revert`, body: { baseRevision: second.body.revision } }
  },
  'proposals.create': async (t) => {
    const d = await dashboard(t)
    return { path: `/dashboards/${d.id}/proposals`, body: { message: 'm', baseRevision: d.revision, ops: titled('Proposed') } }
  },
  'proposals.createDashboard': async () => ({ path: '/proposals', body: { message: 'm', spec: example('service_red', `proposed_${++n}`) } }),
  'proposals.edit': async (t) => ({ path: `/proposals/${(await proposal(t)).proposal}`, body: { ops: titled('Edited') } }),
  'proposals.apply': async (t) => ({ path: `/proposals/${(await proposal(t)).proposal}/apply`, body: {} }),
  'proposals.decline': async (t) => ({ path: `/proposals/${(await proposal(t)).proposal}/decline`, body: { reason: 'no' } }),
  'settings.put': async () => ({ path: '/settings/general', body: { value: { proposalTtlDays: 7 } } }),
  'oauth.approve': async () => {
    const { challenge } = await pkce()
    return { path: '/oauth/approve', body: { request: (await authorize(await newClient(), challenge, { scope: 'dashboards:read' })).handle } }
  },
  'oauth.grants.revoke': async (t) => ({ path: `/oauth/grants/${(await connect(t.admin, { scope: 'dashboards:read' })).grant.id}/revoke`, body: {} }),
}
const writes = ROUTES.filter((r) => r.mutation)
/** The ids, the secrets and the prefixes in a text that are nowhere in the storage. */
const unknownIn = (text: string, storage: string): string[] =>
  [...text.matchAll(/\b(?:[a-z]{1,3}_[A-Za-z0-9]{22}|viz_([A-Za-z0-9]{16})(?:_[A-Za-z0-9]{40})?)\b/g)].filter((m) => !storage.includes(m[1] ?? m[0])).map((m) => m[0])

describe('a dry run', () => {
  it('has a request to try on every route that writes', () => {
    expect(writes.map((r) => r.op).sort()).toEqual(Object.keys(WRITES).sort())
  })

  for (const { op, method } of writes) {
    it(`${op}: asked for in the body, the query or both, it changes nothing; asked for any other way, it is refused and nothing changes; false makes the change`, async () => {
      const t = await newTenant('dry')
      const { path, body } = await WRITES[op]!(t)
      const before = await stored(t)

      for (const [query, extra] of [['', { dryRun: true }], ['dryRun=true', {}], ['dryRun=true', { dryRun: true }]] as const) {
        const res = await call(t.admin, method, withQuery(path, query), { ...body, ...extra })
        expect(res.status, `${query} ${JSON.stringify(extra)}: ${res.text}`).toBeLessThan(300)
        expect(res.body.dryRun).toBe(true)
        expect(await stored(t)).toBe(before)
        expect(Object.keys(res.body)[0]).toBe('dryRun')
        expect(res.headers.get('ETag')).toBeNull()
        // The approval page shows a person the whole connection they are about to make; it is built from this answer.
        if (op !== 'oauth.approve') {
          expect(unknownIn(res.text, before)).toEqual([])
          expect(res.body.shownOnce ?? false).toBe(false)
        }
      }

      const spellings: [query: string, extra: Record<string, unknown>][] = [
        ['dryRun=TRUE', {}], ['dryRun=1', {}], ['dryRun=yes', {}], ['dryRun=', {}], ['dryRun', {}],
        ['dryrun=true', {}], ['dry_run=true', {}], ['dry-run', {}], ['dryRun=true&dryRun=false', {}],
        ['', { dryRun: 'true' }], ['', { dryRun: 1 }], ['', { dryRun: null }], ['', { dryRun: [true] }],
        ['', { dryrun: true }], ['', { dry_run: true }], ['', { DryRun: true }],
        ['dryRun=true', { dryRun: false }], ['dryRun=false', { dryRun: true }],
      ]
      for (const [query, extra] of spellings) {
        const asked = readDryRun(new URLSearchParams(query), extra)
        if (asked.ok) throw new Error(`${query} ${JSON.stringify(extra)} is a proper spelling`)
        const res = await call(t.admin, method, withQuery(path, query), { ...body, ...extra })
        expect(res.status, `${query} ${JSON.stringify(extra)}: ${res.text}`).toBe(422)
        expect(res.body).toMatchObject({ code: 'invalid', field: asked.problems[0]!.path, detail: asked.problems[0]!.message, fix: DRY_RUN_FIX })
      }
      // Bodies that cannot hold it.
      expect((await call(t.admin, method, path, '{"dryRun": tru')).status).toBe(400)
      for (const text of ['[{"dryRun": true}]', 'null', '"dryRun"', '5']) {
        const res = await call(t.admin, method, path, text)
        expect(res.status, text).toBe(422)
        expect(res.body.detail).toBe('The request body must be a JSON object.')
      }
      expect(await stored(t)).toBe(before)

      const real = await call(t.admin, method, withQuery(path, 'dryRun=false'), { ...body, dryRun: false })
      expect(real.status, real.text).toBeLessThan(300)
      expect(real.body).not.toHaveProperty('dryRun')
      const after = await stored(t)
      expect(after).not.toBe(before)
      if (op !== 'oauth.approve') expect(unknownIn(real.text, after)).toEqual([])
      if (op === 'keys.create') expect(unknownIn(real.text, before)).toHaveLength(3) // its id, its prefix and its secret: what the check above looks for
    })
  }
})

describe('an error', () => {
  it('has the six fields of every error first, and nothing it adds takes the place of one', () => {
    const body = new Problem(409, 'taken', 'It is taken.', 'Choose another.', { status: 'applied', code: 'other', title: 1, holder: 'x' }).body()
    expect(body).toEqual({ type: 'https://viz.bitcru.sh/problems/taken', title: 'Conflict', status: 409, code: 'taken', detail: 'It is taken.', fix: 'Choose another.', holder: 'x' })
    expect(Object.keys(body)).toEqual(['type', 'title', 'status', 'code', 'detail', 'fix', 'holder'])
  })
})

describe('the query', () => {
  it('a parameter a route does not take is refused by name, with the ones it takes, on every route', async () => {
    const t = await newTenant('query')
    const before = await stored(t)
    for (const r of ROUTES) {
      const path = r.path.replace(/\{[a-z]+\}/g, 'x')
      const known = parametersOf(r).map((p) => p.replace('*', '<name>'))
      // Any case but its own is another name, and a read has no dry run.
      for (const name of ['by', 'Limit', 'var.', 'constructor', '__proto__', ...(r.mutation ? [] : ['dryRun', 'dry_run'])]) {
        const res = await call(t.admin, r.method, `${path}?${name}=true`, r.mutation ? {} : undefined)
        expect(res.status, `${r.method} ${path}?${name}: ${res.text}`).toBe(400)
        expect(res.body).toMatchObject({ code: 'unknown-parameter', field: name, detail: `Unknown query parameter "${name}".` })
        expect(res.body.fix).toBe(known.length ? `This request takes: ${known.join(', ')}.` : 'This request takes no query parameters; leave it out.')
      }
    }
    expect(await stored(t)).toBe(before)
  })

  it('a parameter that has one value is refused when it is sent twice, on every route; a variable has as many as are sent', async () => {
    const t = await newTenant('query')
    await createDashboard(t.admin, 'red')
    const before = await stored(t)
    let tried = 0
    for (const r of ROUTES) {
      for (const name of r.query.filter((p) => !p.endsWith('*'))) {
        // The same value twice, too: two of anything is not what the route takes.
        for (const [query, times] of [[`${name}=a&${name}=b`, 2], [`${name}=1&${name}=1`, 2], [`${name}=&${name}=1&${name}=1`, 3]] as const) {
          const res = await call(t.admin, r.method, `${r.path.replace(/\{[a-z]+\}/g, 'red')}?${query}`, r.mutation ? {} : undefined)
          expect([res.status, res.body.code, res.body.field, res.body.detail, res.body.fix], `${r.method} ${r.path}?${query}`).toEqual([400, 'bad-parameter', name, `"${name}" is given ${times} times.`, 'Send it once: it has one value.'])
          tried++
        }
      }
    }
    expect(tried).toBeGreaterThan(60)
    expect((await get(t.admin, '/dashboards/red?view=resolved&var.service=a&var.service=b')).status).toBe(200)
    expect((await call(t.admin, 'DELETE', '/dashboards/red?dryRun=true&dryRun=true')).body.dryRun).toBe(true) // its own rule: contracts/dry-run.ts
    expect((await get(t.admin, '/dashboards/red')).status).toBe(200)
    expect(await stored(t)).toBe(before)
  })

  it('a value outside a parameter\'s list is refused, and each value on it is taken', async () => {
    const t = await newTenant('query')
    await createDashboard(t.admin, 'red')
    const lists: [path: string, name: string, values: readonly string[]][] = [
      ['/audit', 'kind', ['user', 'agent', 'key', 'system']],
      ['/audit', 'targetType', TARGET_TYPES],
      ['/dashboards', 'deleted', ['true', 'false']],
      ['/dashboards/red', 'view', ['spec', 'outline', 'resolved']],
      ['/proposals', 'status', ['open', 'applied', 'declined', 'expired', 'all']],
      ['/oauth/grants', 'status', ['live', 'all']],
    ]
    for (const [path, name, values] of lists) {
      for (const v of values) expect((await get(t.admin, `${path}?${name}=${v}`)).status, `${path}?${name}=${v}`).toBe(200)
      for (const v of ['', 'robot', values[0]!.toUpperCase(), '1']) expect((await get(t.admin, `${path}?${name}=${v}`)).status, `${path}?${name}=${v}`).toBe(400)
    }
    // The lists the audit log filters by hold everything it is written with.
    const seen = await auditOf(t.admin)
    for (const e of seen) {
      expect(TARGET_TYPES).toContain(e.target.type)
      expect((await get(t.admin, `/audit?targetType=${e.target.type}&kind=${e.by.kind}`)).body.items.map((x: any) => x.id)).toContain(e.id)
    }
  })
})

describe('a time', () => {
  const at = new Date(Math.ceil(Date.now() / 1000) * 1000 + 400 * 86_400_000).toISOString() // …:00.000Z, a year or so away
  const year = Number(at.slice(0, 4))
  const NOT_RFC3339 = [
    `${year}`, `Jan 5 ${year}`, at.slice(0, 10), at.slice(0, 19), at.replace('T', ' '), `${at.slice(0, 16)}Z`, `${year}-02-30T00:00:00Z`, `${year}-13-01T00:00:00Z`, `${year}-04-31T00:00:00Z`,
    `${at.slice(0, 10)}T24:00:00Z`, `${at.slice(0, 19)}+0200`, `${at.slice(0, 19)}+24:00`, ` ${at}`, '',
  ]

  it('expiresAt is RFC 3339 with a zone; anything else is refused, not guessed at', async () => {
    const t = await newTenant('time')
    for (const expiresAt of [...NOT_RFC3339, 5, true, [at]]) {
      const res = await post(t.admin, '/keys', { name: 'k', scopes: ['read'], expiresAt })
      expect(res.status, JSON.stringify(expiresAt)).toBe(422)
      expect(res.body.field).toBe('expiresAt')
    }
    const local = `${at.slice(0, 11)}${at.slice(11, 19)}+02:00`
    for (const [expiresAt, meant] of [[at, at], [at.slice(0, 19) + 'Z', at], [at.toLowerCase(), at], [local, new Date(Date.parse(at) - 2 * 3_600_000).toISOString()], [`${at.slice(0, 19)}.123456Z`, `${at.slice(0, 19)}.123Z`]] as const) {
      const res = await post(t.admin, '/keys', { name: `until ${expiresAt}`, scopes: ['read'], expiresAt })
      expect(res.status, `${expiresAt}: ${res.text}`).toBe(201)
      expect(res.body.key.expiresAt).toBe(meant)
    }
    // A leap day where there is one.
    const leap = [year, year + 1, year + 2, year + 3].find((y) => y % 4 === 0)!
    expect((await post(t.admin, '/keys', { name: 'leap', scopes: ['read'], expiresAt: `${leap}-02-29T12:00:00Z`, dryRun: true })).status).toBe(201)
    expect((await post(t.admin, '/keys', { name: 'no leap', scopes: ['read'], expiresAt: `${leap + 1}-02-29T12:00:00Z`, dryRun: true })).status).toBe(422)
  })

  it('so are since and until in the audit log', async () => {
    const t = await newTenant('time')
    for (const field of ['since', 'until']) {
      for (const raw of NOT_RFC3339) {
        const res = await get(t.admin, `/audit?${field}=${encodeURIComponent(raw)}`)
        expect(res.status, `${field}=${raw}`).toBe(400)
        expect(res.body).toMatchObject({ code: 'bad-time', field })
      }
      // A "+" that was not encoded arrives as a space; the answer says so.
      expect((await get(t.admin, `/audit?${field}=${at.slice(0, 19)}+02:00`)).body.fix).toContain('%2B')
      expect((await get(t.admin, `/audit?${field}=${encodeURIComponent(`${at.slice(0, 19)}+02:00`)}`)).status).toBe(200)
    }
    expect((await get(t.admin, `/audit?until=${at}`)).body.items).toHaveLength(1)
    expect((await get(t.admin, `/audit?since=${at}`)).body.items).toHaveLength(0)
  })
})
