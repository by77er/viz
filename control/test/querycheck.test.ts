/** The queries of a dashboard are put to the query service when it is written, which can only add a warning (src/querycheck.ts, D139). */
import { describe, expect, it } from 'vitest'
import worker from '../src/index'
import { checkQueries, queriesOf } from '../src/querycheck'
import { type Res, createDashboard, env, example, get, makeKey, newTenant } from './helpers'

interface Asked {
  query: string
  authorization: string | null
}
/** A query service as `/api/v1/plan` answers: `sum(up` cannot be read, `limitk` is not implemented, the rest is fine. */
function service(answer?: (q: string) => Response | Promise<Response>) {
  const asked: Asked[] = []
  const fetch = async (req: Request): Promise<Response> => {
    expect([req.method, new URL(req.url).pathname]).toEqual(['POST', '/api/v1/plan'])
    const form = new URLSearchParams(await req.text()), query = form.get('query')!
    expect(form.get('time')).toBe('0') // a plan for now would read the files that describe the series
    asked.push({ query, authorization: req.headers.get('Authorization') })
    if (answer) return answer(query)
    if (query.startsWith('sum(up')) return Response.json({ status: 'error', errorType: 'bad_data', error: 'parse error: unclosed left parenthesis' }, { status: 400 })
    if (query.startsWith('limitk')) return Response.json({ status: 'error', errorType: 'unsupported', error: 'limitk' }, { status: 422 })
    return Response.json({ status: 'success', data: {} })
  }
  return { asked, binding: { fetch } as unknown as Fetcher }
}
async function send(query: Fetcher | undefined, key: string, method: string, path: string, body: unknown): Promise<Res> {
  const res = await worker.fetch!(
    new Request(`https://viz.example/api/v1/control${path}`, { method, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) as never,
    { TENANT: env.TENANT, CONFIG: env.CONFIG, QUERY: query } as never,
    {} as ExecutionContext,
  )
  const text = await res.text()
  return { status: res.status, headers: res.headers, text, body: JSON.parse(text) }
}
const QID = 'req_rate_total'
const board = (id: string, expr: string) => {
  const spec = example('service_red', id)
  spec.queries[QID].expr = expr
  return spec
}
const said = (lint: { code: string; path: string }[]) => lint.filter((l) => l.code.startsWith('query-')).map((l) => [l.code, l.path])
const WRONG = [['query-invalid', `/queries/${QID}/expr`]]

describe('the queries of a dashboard', () => {
  it('one that cannot be read is a warning in the answer, to a dry run as well, and the dashboard is stored; the caller\'s own key asks', async () => {
    const t = await newTenant('queries')
    const s = service()
    const dry = await send(s.binding, t.admin, 'POST', '/dashboards', { spec: board('red', 'sum(up'), dryRun: true })
    expect([dry.status, said(dry.body.lint)], dry.text).toEqual([201, WRONG])
    expect(dry.body.lint.at(-1).message).toContain('unclosed left parenthesis')
    expect(s.asked.length).toBeGreaterThan(1)
    expect(new Set(s.asked.map((a) => a.authorization))).toEqual(new Set([`Bearer ${t.admin}`]))
    expect(s.asked.filter((a) => a.query.includes('$'))).toEqual([]) // with the defaults of the variables

    const made = await send(s.binding, t.admin, 'POST', '/dashboards', { spec: board('red', 'sum(up') })
    expect([made.status, said(made.body.lint)]).toEqual([201, WRONG])
    expect(made.text).not.toContain('queriesNotChecked')
    expect(made.body.queries).toBeUndefined()
    expect((await get(t.admin, '/dashboards/red')).body.spec.queries[QID].expr).toBe('sum(up')
  })

  it('a change asks about what it changes only: a patch, a proposal, its application, and a revert', async () => {
    const t = await newTenant('queries')
    await createDashboard(t.admin, 'red')
    const { revision } = (await get(t.admin, '/dashboards/red')).body
    const writer = await makeKey(t.admin, ['dashboards:write'])
    const s = service()
    const ops = (value: string) => [{ op: 'replace', path: `/queries/${QID}/expr`, value }]

    const proposed = await send(s.binding, writer.key, 'POST', '/dashboards/red/proposals', { message: 'm', baseRevision: revision, ops: ops('sum(up') })
    expect([proposed.status, said(proposed.body.review.result.lint)], proposed.text).toEqual([202, WRONG])
    const applied = await send(s.binding, t.admin, 'POST', `/proposals/${proposed.body.proposal.id}/apply`, {})
    expect([applied.status, said(applied.body.lint)], applied.text).toEqual([200, WRONG])
    const patched = await send(s.binding, t.admin, 'PATCH', '/dashboards/red', { baseRevision: applied.body.revision, ops: ops('limitk(1, up)') })
    expect([patched.status, said(patched.body.lint)], patched.text).toEqual([200, [['query-unsupported', `/queries/${QID}/expr`]]])
    const back = await send(s.binding, t.admin, 'POST', '/dashboards/red/revisions/2/revert', { baseRevision: patched.body.revision })
    expect([back.status, said(back.body.lint)], back.text).toEqual([200, WRONG])
    expect(s.asked.map((a) => a.query)).toEqual(['sum(up', 'sum(up', 'limitk(1, up)', 'sum(up'])

    const renamed = await send(s.binding, t.admin, 'PATCH', '/dashboards/red', { baseRevision: back.body.revision, ops: [{ op: 'replace', path: '/metadata/title', value: 'Renamed' }] })
    expect([renamed.status, said(renamed.body.lint), s.asked.length]).toEqual([200, [], 4])
    const create = await send(s.binding, writer.key, 'POST', '/proposals', { message: 'm', spec: board('blue', 'sum(up') })
    expect([create.status, said(create.body.review.result.lint)], create.text).toEqual([202, WRONG])
  })

  it('when nobody can say, the write is made all the same and the answer says how many were not checked', async () => {
    const t = await newTenant('queries')
    const all = queriesOf(board('x', 'up')).length
    const away: Record<string, Fetcher | undefined> = {
      absent: undefined,
      down: service(() => Promise.reject(new Error('gone'))).binding,
      'not JSON': service(() => new Response('error code: 1101', { status: 500 })).binding,
      'refuses the key': service(() => Response.json({ status: 'error', errorType: 'unauthorized', error: 'no' }, { status: 403 })).binding,
    }
    let n = 0
    for (const [what, binding] of Object.entries(away)) {
      const res = await send(binding, t.admin, 'POST', '/dashboards', { spec: board(`away_${++n}`, 'sum(up') })
      expect([res.status, said(res.body.lint), res.body.queriesNotChecked], what).toEqual([201, [], all])
    }
    const writer = await makeKey(t.admin, ['dashboards:write'])
    const proposed = await send(undefined, writer.key, 'POST', '/proposals', { message: 'm', spec: board('proposed', 'sum(up') })
    expect([proposed.status, proposed.body.review.result.queriesNotChecked], proposed.text).toEqual([202, all])
  })

  it('one that the defaults of its variables do not fill in is not asked about: lint says so, and it is not counted', async () => {
    const t = await newTenant('queries')
    const spec = board('red', 'up > $limit')
    spec.variables = { ...spec.variables, limit: { kind: 'text', label: 'Limit' } }
    const s = service()
    const res = await send(s.binding, t.admin, 'POST', '/dashboards', { spec })
    expect([res.status, said(res.body.lint), res.body.queriesNotChecked], res.text).toEqual([201, [], undefined])
    expect(res.body.lint.map((l: { code: string; path: string }) => [l.code, l.path])).toContainEqual(['bare-variable', `/queries/${QID}/expr`])
    expect(s.asked.length).toBe(queriesOf(board('red', 'up')).length - 1)
    expect(s.asked.filter((a) => a.query.includes('$limit'))).toEqual([])
  })

  it('a service that hangs is waited for once, however many queries there are; no more than three are asked at a time, and thirty in all', async () => {
    const queries = Array.from({ length: 40 }, (_, i) => ({ path: `/queries/q${i}/expr`, expr: `m${i}` }))
    const hangs = { fetch: (req: Request) => new Promise((_, no) => req.signal.addEventListener('abort', () => no(req.signal.reason))) } as unknown as Fetcher
    const began = performance.now()
    expect(await checkQueries(hangs, 'Bearer x', queries, 200)).toEqual({ issues: [], notChecked: 40 })
    expect(performance.now() - began).toBeLessThan(2_000)

    let now = 0
    let most = 0
    const s = service(async () => {
      most = Math.max(most, ++now)
      await new Promise((r) => setTimeout(r, 5))
      now--
      return Response.json({ status: 'success' })
    })
    expect(await checkQueries(s.binding, 'Bearer x', queries)).toEqual({ issues: [], notChecked: 10 })
    expect([most, s.asked.length]).toEqual([3, 30])
  })
})
