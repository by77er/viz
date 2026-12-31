/**
 * What a body may be, on every route that takes one: how deep it nests, and how much a patch in it may make of a dashboard.
 */
import { runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { ROUTES } from '../src/routes'
import { call, createDashboard, newTenant, post, stubOf } from './helpers'
import { dumpOf } from './storage'

type T = { tenant: string; admin: string }
const stored = (t: T) => runInDurableObject(stubOf(t.tenant), (_i, s) => JSON.stringify(dumpOf(s).rows))
let n = 0
const dashboard = async (t: T) => {
  const id = `board_${++n}`
  return { id, revision: (await createDashboard(t.admin, id)).body.revision as string }
}

describe('a body', () => {
  const nested = (levels: number) => '['.repeat(levels) + ']'.repeat(levels)
  const said = 'The request body has more than 100 arrays and objects inside one another.'

  it('with more than 100 arrays and objects inside one another is refused, on every route that takes one', async () => {
    const t = await newTenant('deep')
    const before = await stored(t)
    for (const { method, path } of ROUTES.filter((r) => r.mutation)) {
      for (const levels of [100, 5_000, 200_000]) {
        const res = await call(t.admin, method, path.replace(/\{[a-z]+\}/g, 'x'), `{"spec":${nested(levels)}}`)
        expect(res.status, `${method} ${path}, ${levels}: ${res.text.slice(0, 200)}`).toBe(422)
        expect(res.body).toMatchObject({ code: 'invalid', detail: said })
      }
    }
    expect(await stored(t)).toBe(before)
    // One less is read, and answered for what it says.
    const res = await post(t.admin, '/dashboards', `{"spec":${nested(99)}}`)
    expect(res.status).toBe(422)
    expect(res.body.detail).not.toBe(said)
  })

  it('a patch may not make more of a dashboard than one can be: not deeper, and not by copying; written or proposed', async () => {
    const t = await newTenant('deep')
    const d = await dashboard(t)
    const before = await stored(t)
    const copies = Array.from({ length: 40 }, (_, i) => ({ op: 'copy', from: '/panels', path: `/panels/again_${i}` }))
    const deeper = Array.from({ length: 3 }, (_, i) => ({ op: 'add', path: `/metadata${'/a'.repeat(1 + 40 * i)}`, value: JSON.parse('{"a":'.repeat(40) + '0' + '}'.repeat(40)) }))
    for (const [ops, says] of [[copies, 'The copies in this patch would add more than'], [deeper, 'more than 100 arrays and objects inside one another']] as const) {
      for (const res of [
        await call(t.admin, 'PATCH', `/dashboards/${d.id}`, { ops, baseRevision: d.revision }),
        await call(t.admin, 'PATCH', `/dashboards/${d.id}`, { ops, baseRevision: d.revision, propose: true }),
        await post(t.admin, `/dashboards/${d.id}/proposals`, { ops, baseRevision: d.revision, message: 'm' }),
      ]) {
        expect(res.status, res.text.slice(0, 300)).toBe(422)
        expect(res.body.errors).toHaveLength(1)
        expect(res.body.errors[0]).toMatchObject({ code: 'patch-failed', message: expect.stringContaining(says) })
      }
    }
    expect(await stored(t)).toBe(before)
  })
  it('the copies of all changes of a proposal count together', async () => {
    const t = await newTenant('deep')
    const d = await dashboard(t)
    const before = await stored(t)
    const change = (i: number) => ({ name: `c${i}`, reason: 'r', ops: Array.from({ length: 16 }, (_, k) => (k % 2 ? { op: 'remove', path: '/copied' } : { op: 'copy', from: '', path: '/copied' })) })
    const propose = (n: number) => post(t.admin, `/dashboards/${d.id}/proposals`, { message: 'm', baseRevision: d.revision, changes: [{ name: 'title', reason: 'r', ops: [{ op: 'replace', path: '/metadata/title', value: 'New' }] }, ...Array.from({ length: n }, (_, i) => change(i))] })
    const many = await propose(20)
    expect(many.status, many.text.slice(0, 300)).toBe(422)
    expect(many.text).toContain('The copies in this patch would add more than')
    expect(await stored(t)).toBe(before)
    expect((await propose(5)).status).toBe(202)
  })
})
