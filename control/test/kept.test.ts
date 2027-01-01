import { runInDurableObject } from 'cloudflare:test'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Caps } from '../src/caps'
import { moments } from '../src/kept'
import type { Tenant } from '../src/tenant'
import { type Res, auditOf, call, createDashboard, example, get, makeKey, newTenant, post, stubOf } from './helpers'

/** What is kept of a tenant's dashboards and proposals, and what gives way when a cap is reached (src/kept.ts). */

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const setCaps = (tenant: string, c: Partial<Caps>) => runInDurableObject(stubOf(tenant), (i: Tenant) => void Object.assign(i.caps, c))
const sql = <T>(tenant: string, query: string, ...bind: SqlStorageValue[]) => runInDurableObject(stubOf(tenant), (_i, s) => s.storage.sql.exec(query, ...bind).toArray() as T[])
const retitle = (title: string) => [{ op: 'replace', path: '/metadata/title', value: title }]
const patch = (key: string, id: string, baseRevision: string, title: string): Promise<Res> => call(key, 'PATCH', `/dashboards/${id}`, { ops: retitle(title), baseRevision })

/** `n` edits one after another. Answers the revision ids, the first one the revision it started from. */
async function edits(key: string, id: string, n: number): Promise<string[]> {
  const out: string[] = [(await get(key, `/dashboards/${id}`)).body.revision]
  for (let i = 1; i <= n; i++) {
    const r = await patch(key, id, out.at(-1)!, `${id} ${i} of ${n}`)
    expect(r.status, r.text).toBe(200)
    out.push(r.body.revision)
  }
  return out
}
/** How long ago each revision of a dashboard was written. */
const ages = async (tenant: string, dashboard: string, by: Record<number, number>) => {
  for (const [number, age] of Object.entries(by)) await sql(tenant, 'UPDATE revisions SET at = ? WHERE tenant = ? AND dashboard = ? AND number = ?', Date.now() - age, tenant, dashboard, Number(number))
}
const numbers = async (key: string, id: string): Promise<number[]> => (await get(key, `/dashboards/${id}/revisions?limit=200`)).body.items.map((r: { number: number }) => r.number)
/** The size of each dashboard as it is kept, which must be the sum of its revisions whatever happened. */
async function sizes(tenant: string): Promise<Record<string, number>> {
  const rows = await sql<{ id: string; bytes: number; really: number | null }>(tenant, 'SELECT id, bytes, (SELECT SUM(r.bytes) FROM revisions r WHERE r.tenant = d.tenant AND r.dashboard = d.id) AS really FROM dashboards d WHERE tenant = ? ORDER BY id', tenant)
  for (const r of rows) expect(r.bytes, r.id).toBe(r.really)
  return Object.fromEntries(rows.map((r) => [r.id, r.bytes]))
}
/** Which revisions went, by dashboard, as the audit log says. */
async function removed(admin: string): Promise<Record<string, number[]>> {
  const out: Record<string, number[]> = {}
  for (const e of await auditOf(admin)) for (const [id, ns] of Object.entries((e.after?.revisionsRemoved ?? {}) as Record<string, number[]>)) out[id] = [...(out[id] ?? []), ...ns].sort((a, b) => a - b)
  return out
}
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1)

/** A time ahead of the clock, so that no alarm set by it comes during a test: which revisions go depends on when they were made. */
const T = 7 * 2 ** 38 // 2030-12-22
const clock = (now: number) => void vi.spyOn(Date, 'now').mockReturnValue(now)
afterEach(() => void vi.restoreAllMocks())

describe('the revisions of a dashboard', () => {
  it('past their number, those that were current for a short time go, never the newest nor what an open proposal is based on, and the audit log says which', async () => {
    clock(T)
    const t = await newTenant('kept')
    const writer = await makeKey(t.admin, ['dashboards:write'])
    await createDashboard(t.admin, 'red')
    await edits(t.admin, 'red', 4)
    // Current for a minute, ten hours, five minutes, three hours, and until now.
    await ages(t.tenant, 'red', { 1: 20 * HOUR, 2: 20 * HOUR - MINUTE, 3: 10 * HOUR, 4: 10 * HOUR - 5 * MINUTE, 5: 7 * HOUR })
    const spec = (await get(t.admin, '/dashboards/red')).body
    const panel = Object.keys(spec.spec.panels)[0]!
    const p = await post(writer.key, '/dashboards/red/proposals', { message: 'm', baseRevision: spec.revision, ops: [{ op: 'replace', path: `/panels/${panel}/title`, value: 'Proposed' }] })
    expect(p.status, p.text).toBe(202)

    await setCaps(t.tenant, { maxRevisionsPerDashboard: 8, newestRevisions: 3 })
    const all = await edits(t.admin, 'red', 40) // number 5 to number 45
    expect(await numbers(t.admin, 'red')).toEqual([45, 44, 43, 5, 4, 3, 2, 1])
    expect((await removed(t.admin)).red).toEqual(upTo(45).filter((n) => n > 5 && n < 43))
    await sizes(t.tenant)

    // One that went is answered like one that never was, and a write based on it is stale, not an error.
    for (const res of [await get(t.admin, '/dashboards/red/revisions/20'), await get(t.admin, '/dashboards/red?revision=20'), await post(t.admin, '/dashboards/red/revisions/20/revert', { baseRevision: all.at(-1) })]) {
      expect(res.status).toBe(404)
      expect(res.body).toMatchObject({ code: 'not-found', detail: 'No such revision, or it is no longer kept.' })
      expect(res.body.fix).toContain('/api/v1/control/dashboards/red/revisions')
    }
    expect((await patch(t.admin, 'red', all[15]!, 'x')).body).toMatchObject({ code: 'stale-revision', detail: expect.stringMatching(new RegExp(`^No revision ${all[15]} of this dashboard is known`)), changedUnderneath: null, revisionsSince: [], currentNumber: 45 })
    const known = (await patch(t.admin, 'red', all[0]!, 'x')).body
    expect(known.detail).toContain(`The dashboard changed since revision ${all[0]}`)
    expect(known.changedUnderneath.join()).toContain('red 40 of 40')
    expect(known.revisionsSince.map((r: { number: number }) => r.number)).toEqual([43, 44, 45])

    // The proposal is reviewed against its base and applied; an old revision is put back. Numbers go on.
    const id: string = p.body.proposal.id
    expect((await get(t.admin, `/proposals/${id}`)).body.review).toMatchObject({ moved: true, needsRebase: false })
    expect((await post(t.admin, `/proposals/${id}/apply`)).body).toMatchObject({ outcome: 'applied', number: 46 })
    const back = await post(t.admin, '/dashboards/red/revisions/2/revert', { baseRevision: (await get(t.admin, '/dashboards/red')).body.revision })
    expect(back.body).toMatchObject({ outcome: 'applied', number: 47, revertedTo: 2 })
    const kept = await numbers(t.admin, 'red')
    expect(kept).toHaveLength(8)
    expect((await removed(t.admin)).red).toEqual(upTo(47).filter((n) => !kept.includes(n)))
    await sizes(t.tenant)
  })

  it('what an open proposal is based on stays, though it was current for a moment only, and goes once the proposal is closed', async () => {
    clock(T)
    const t = await newTenant('kept')
    await createDashboard(t.admin, 'red')
    const base = (await edits(t.admin, 'red', 1)).at(-1)!
    const panel = Object.keys((await get(t.admin, '/dashboards/red')).body.spec.panels)[0]!
    const p = await post(t.admin, '/dashboards/red/proposals', { message: 'm', baseRevision: base, ops: [{ op: 'replace', path: `/panels/${panel}/title`, value: 'Proposed' }] })
    await setCaps(t.tenant, { maxRevisionsPerDashboard: 5, newestRevisions: 2 })
    await edits(t.admin, 'red', 10)
    expect(await numbers(t.admin, 'red')).toEqual([12, 11, 10, 2, 1])
    expect((await post(t.admin, `/proposals/${p.body.proposal.id}/decline`, { reason: 'no' })).status).toBe(200)
    await edits(t.admin, 'red', 1)
    expect(await numbers(t.admin, 'red')).toEqual([13, 12, 11, 10, 1])
  })

  it('one change takes at most 1,000 away, and the next changes the rest', async () => {
    clock(T)
    const t = await newTenant('kept')
    await createDashboard(t.admin, 'red')
    // As a dashboard would be whose limit was lowered: 2,300 revisions too many.
    await sql(t.tenant, `INSERT INTO revisions (tenant, dashboard, number, revision, at, by, kind, message, summary, spec, bytes)
      WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 2799)
      SELECT tenant, dashboard, i, revision, at, by, kind, message, summary, spec, bytes FROM revisions, n WHERE tenant = ? AND number = 1`, t.tenant)
    await sql(t.tenant, 'UPDATE dashboards SET head = 2799 WHERE tenant = ?', t.tenant)
    let base: string = (await get(t.admin, '/dashboards/red')).body.revision
    const left: number[] = []
    for (let i = 0; i < 4; i++) {
      const res = await patch(t.admin, 'red', base, `edit ${i}`)
      expect(res.status, res.text).toBe(200)
      base = res.body.revision
      left.push((await sql<{ n: number }>(t.tenant, 'SELECT COUNT(*) AS n FROM revisions WHERE tenant = ?', t.tenant))[0]!.n)
    }
    expect(left).toEqual([1800, 801, 500, 500])
    await sizes(t.tenant)
  })

  it('so does one that needs their room, and it is not refused when the thousandth goes in the last dashboard that has history', async () => {
    clock(T)
    for (const [ids, each, left] of [[['a'], 1_500, [501, 40, 40]], [['a', 'b'], 700, [401, 40, 40]]] as const) {
      const t = await newTenant('kept')
      for (const id of ids) await createDashboard(t.admin, id)
      await sql(t.tenant, `INSERT INTO revisions (tenant, dashboard, number, revision, at, by, kind, message, summary, spec, bytes)
        WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
        SELECT tenant, dashboard, i, revision, at, by, kind, message, summary, spec, bytes FROM revisions, n WHERE tenant = ? AND number = 1`, each, t.tenant)
      await sql(t.tenant, 'UPDATE dashboards SET head = ? WHERE tenant = ?', each, t.tenant)
      const one = (await sizes(t.tenant)).a! / each
      await setCaps(t.tenant, { maxRevisionsPerDashboard: 5_000, maxTenantBytes: Math.round(one * 40.5) })
      const were: number[] = []
      for (const id of ['x', 'y', 'z']) {
        const res = await post(t.admin, '/dashboards', { spec: example('service_red', id) })
        expect(res.status, `${ids.length} x ${each}, ${id}: ${res.text}`).toBe(201)
        were.push((await sql<{ n: number }>(t.tenant, 'SELECT COUNT(*) AS n FROM revisions WHERE tenant = ?', t.tenant))[0]!.n)
      }
      expect(were, `${ids.length} x ${each}`).toEqual(left)
      await sizes(t.tenant)
    }
  })

  it('what is left is spread over the whole history, not the last stretch of it', async () => {
    clock(T + HOUR)
    const t = await newTenant('kept')
    await createDashboard(t.admin, 'red')
    await setCaps(t.tenant, { maxRevisionsPerDashboard: 12, newestRevisions: 2 })
    // One edit an hour.
    let base = (await get(t.admin, '/dashboards/red')).body.revision
    for (let n = 2; n <= 60; n++) {
      clock(T + n * HOUR)
      base = (await patch(t.admin, 'red', base, `edit ${n}`)).body.revision
    }
    const kept = await numbers(t.admin, 'red')
    expect(kept).toHaveLength(12)
    expect([kept[0], kept.at(-1)]).toEqual([60, 1])
    const gaps = kept.slice(0, -1).map((n, i) => n - kept[i + 1]!)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(10) // of 59 hours with 12 kept: 5.4 if they were even
  })
})

describe('the bytes of a tenant\'s dashboards', () => {
  it('past them, history gives way, from the dashboard with the most; what a dashboard was at the end of the last days and weeks stays; when nothing else is left a change is refused, and deleting a dashboard makes room at once', async () => {
    clock(T)
    const t = await newTenant('kept')
    for (const id of ['a', 'b']) await createDashboard(t.admin, id)
    await edits(t.admin, 'a', 8)
    await edits(t.admin, 'b', 2)
    await ages(t.tenant, 'a', { 1: 50 * DAY, 2: 40 * DAY, 3: 20 * DAY, 4: 14 * DAY, 5: 5.1 * DAY, 6: 4.3 * DAY, 7: 3 * HOUR, 8: 2 * HOUR, 9: HOUR })
    const before = await sizes(t.tenant)
    const one = before.b! / 3
    await setCaps(t.tenant, { maxTenantBytes: Math.round(before.a! + before.b! + one / 2), newestRevisions: 2 })

    // Each new dashboard takes the place of one old revision: of `a`, the ones that were current the shortest
    // first and one of the newest last, then of `b`. T is 4.8 hours into a Sunday: days ended 0.2, 1.2 … 6.2 days ago, weeks 6.2, 13.2 … 34.2.
    const went: (number | string)[] = []
    for (const id of ['c', 'd', 'e', 'f', 'g', 'h']) {
      const was = { a: await numbers(t.admin, 'a'), b: await numbers(t.admin, 'b') }
      expect((await createDashboard(t.admin, id)).status).toBe(201)
      const is = { a: await numbers(t.admin, 'a'), b: await numbers(t.admin, 'b') }
      went.push(...was.a.filter((n) => !is.a.includes(n)), ...was.b.filter((n) => !is.b.includes(n)).map((n) => `b${n}`))
    }
    expect(went).toEqual([7, 5, 3, 1, 8, 'b2'])
    expect(await numbers(t.admin, 'a')).toEqual([9, 6, 4, 2])
    expect(await numbers(t.admin, 'b')).toEqual([3, 1])
    expect(await removed(t.admin)).toEqual({ a: [1, 3, 5, 7, 8], b: [2] })

    const full = await post(t.admin, '/dashboards', { spec: example('service_red', 'i') })
    expect(full.status).toBe(409)
    expect(full.body).toMatchObject({ code: 'tenant-storage-full', limitBytes: Math.round(before.a! + before.b! + one / 2) })
    expect(full.body.usedBytes).toBeGreaterThan(full.body.limitBytes)
    expect(full.body.fix).toContain('Delete a dashboard')
    expect((await get(t.admin, '/dashboards')).body.total).toBe(8) // the half-made one did not stay
    expect(await numbers(t.admin, 'a')).toEqual([9, 6, 4, 2])

    // An edit replaces the current version of its dashboard, which is not one that has to stay.
    expect((await patch(t.admin, 'c', (await get(t.admin, '/dashboards/c')).body.revision, 'c2')).status).toBe(409) // it is: what `c` was at first
    expect((await call(t.admin, 'DELETE', '/dashboards/c')).status).toBe(200)
    expect((await createDashboard(t.admin, 'i')).status).toBe(201)
    // Restored, the deleted one would need the room again.
    expect((await post(t.admin, '/dashboards/c/restore')).body.code).toBe('tenant-storage-full')
    expect((await get(t.admin, '/dashboards?deleted=true')).body.items.map((d: { id: string }) => d.id)).toEqual(['c'])
    await call(t.admin, 'DELETE', '/dashboards/d')
    expect((await post(t.admin, '/dashboards/c/restore')).status).toBe(200)
    await sizes(t.tenant)
  })

  it('what the open proposals of every dashboard are based on stays, each of them, whichever dashboard is changed', async () => {
    clock(T)
    const t = await newTenant('kept')
    for (const id of ['a', 'b']) await createDashboard(t.admin, id)
    const panel = Object.keys((await get(t.admin, '/dashboards/a')).body.spec.panels)[0]!
    const proposals: string[] = []
    for (const n of [2, 3]) {
      const base = (await edits(t.admin, 'a', n)).at(-1)! // number 3, then number 6
      const p = await post(t.admin, '/dashboards/a/proposals', { message: 'm', baseRevision: base, ops: [{ op: 'replace', path: `/panels/${panel}/title`, value: 'Proposed' }] })
      expect(p.status, p.text).toBe(202)
      proposals.push(p.body.proposal.id)
    }
    await edits(t.admin, 'a', 4)
    await edits(t.admin, 'b', 3)
    // All of it was made today, so besides the two bases only the first and the current one of each dashboard have to stay.
    const size = await sizes(t.tenant)
    await setCaps(t.tenant, { maxTenantBytes: Math.round((size.a! * 4) / 10 + (size.b! * 2) / 4) + 600, newestRevisions: 0 })
    expect((await patch(t.admin, 'b', (await get(t.admin, '/dashboards/b')).body.revision, 'x')).status).toBe(200)
    expect(await numbers(t.admin, 'a')).toEqual([10, 6, 3, 1])
    expect(await numbers(t.admin, 'b')).toEqual([5, 1])
    for (const id of proposals) expect((await get(t.admin, `/proposals/${id}`)).body.review).toMatchObject({ moved: true, needsRebase: false })
  })

  it('what a dashboard was at the end of a day that is not a week ago yet stays, and is there when it is', async () => {
    clock(T)
    const t = await newTenant('kept')
    await createDashboard(t.admin, 'a')
    await edits(t.admin, 'a', 3)
    await ages(t.tenant, 'a', { 1: 60 * DAY, 2: 5 * DAY, 3: 2 * DAY, 4: HOUR })
    await setCaps(t.tenant, { maxTenantBytes: (await sizes(t.tenant)).a! + 100, newestRevisions: 1 })
    expect((await post(t.admin, '/dashboards', { spec: example('service_red', 'b') })).body.code).toBe('tenant-storage-full')
    clock(T + 3 * DAY)
    expect((await get(t.admin, '/dashboards/a/revisions/2')).status).toBe(200) // what it was a week ago
  })

  it('the moments are the ends of the last seven days and of the last five weeks', () => {
    const at = (now: string) => moments(Date.parse(now)).map((m) => new Date(m).toISOString().replace('T00:00:00.000Z', ''))
    // 2031-01-01 is a Wednesday. The start of a day is the end of the one before; a Monday that of a week.
    const days = ['2031-01-01', '2030-12-31', '2030-12-30', '2030-12-29', '2030-12-28', '2030-12-27', '2030-12-26']
    expect(at('2031-01-01T12:00:00Z')).toEqual([...days, '2030-12-23', '2030-12-16', '2030-12-09', '2030-12-02'])
    expect(at('2030-12-30T00:00:00Z')).toEqual([...days.slice(2), '2030-12-25', '2030-12-24', '2030-12-23', '2030-12-16', '2030-12-09', '2030-12-02'])
    expect(at('2030-12-29T23:59:59.999Z')[0]).toBe('2030-12-29')
  })

  it('however often it is changed, and for months, what it was at each of the moments is there', { timeout: 60_000 }, async () => {
    const t = await newTenant('kept')
    clock(T)
    await createDashboard(t.admin, 'red')
    await setCaps(t.tenant, { maxRevisionsPerDashboard: 13, newestRevisions: 1 })
    const all = [{ number: 1, at: T }]
    let base = (await get(t.admin, '/dashboards/red')).body.revision
    let now = T
    let most = 0
    for (let n = 2; n <= 220; n++) {
      now += ((n * 7919) % 17) * HOUR + MINUTE // from a minute to 16 hours: 73 days in all
      clock(now)
      const r = await patch(t.admin, 'red', base, `edit ${n}`)
      expect(r.status, r.text).toBe(200)
      base = r.body.revision
      all.push({ number: n, at: now })
      const kept = await numbers(t.admin, 'red')
      const was = moments(now).map((m) => (all.filter((r) => r.at <= m).at(-1) ?? all[0]!).number)
      expect(kept, `after edit ${n}`).toEqual(expect.arrayContaining(was))
      most = Math.max(most, new Set(was).size)
      expect(kept.length).toBeLessThanOrEqual(13)
    }
    expect(now - T).toBeGreaterThan(60 * DAY)
    expect(most).toBe(11)
  })

  it('one change removes about a thousand revisions at most, and the next one goes on', async () => {
    const t = await newTenant('kept')
    for (const id of ['a', 'b', 'c', 'd', 'e']) await createDashboard(t.admin, id)
    await sql(t.tenant, `INSERT INTO revisions (tenant, dashboard, number, revision, spec, bytes, at, by, message, kind, summary)
      WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 402) SELECT d.tenant, d.id, i, 'r', '{}', 1000, i, '{}', '', 'patch', '[]' FROM dashboards d, n WHERE d.tenant = ?`, t.tenant)
    await sql(t.tenant, 'UPDATE dashboards SET head = 402 WHERE tenant = ?', t.tenant)
    const left = async () => (await sql<{ n: number }>(t.tenant, 'SELECT COUNT(*) AS n FROM revisions WHERE tenant = ?', t.tenant))[0]!.n
    const before = await left()
    await setCaps(t.tenant, { maxTenantBytes: 200_000 })
    expect((await createDashboard(t.admin, 'f')).status).toBe(201)
    const first = before + 1 - (await left())
    expect(first).toBeGreaterThanOrEqual(1_000)
    expect(first).toBeLessThan(1_000 + 402) // the dashboard with which the thousand is full is finished
    expect((await createDashboard(t.admin, 'g')).status).toBe(201)
    expect(await left()).toBeLessThan(before + 2 - first - 500)
    await sizes(t.tenant)
  })

  it('a dry run says the same, and removes nothing', async () => {
    const t = await newTenant('kept')
    await createDashboard(t.admin, 'a')
    await edits(t.admin, 'a', 3)
    const bytes = (await sizes(t.tenant)).a!
    await setCaps(t.tenant, { maxTenantBytes: Math.round(bytes * 1.1) })
    expect((await post(t.admin, '/dashboards', { spec: example('service_red', 'b'), dryRun: true })).status).toBe(201)
    expect(await numbers(t.admin, 'a')).toEqual([4, 3, 2, 1])
    await setCaps(t.tenant, { maxTenantBytes: Math.round(bytes / 4) })
    expect((await post(t.admin, '/dashboards', { spec: example('service_red', 'b'), dryRun: true })).body.code).toBe('tenant-storage-full')
    expect(await numbers(t.admin, 'a')).toEqual([4, 3, 2, 1])
    expect(await removed(t.admin)).toEqual({})
  })
})

describe('the number of dashboards', () => {
  it('counts those in use: a deleted one makes room at once, and is not restored into a full tenant', async () => {
    const t = await newTenant('kept')
    await setCaps(t.tenant, { maxDashboards: 2 })
    for (const id of ['a', 'b']) await createDashboard(t.admin, id)
    expect((await post(t.admin, '/dashboards', { spec: example('service_red', 'c') })).body).toMatchObject({ code: 'too-many-dashboards', limit: 2 })
    await call(t.admin, 'DELETE', '/dashboards/a')
    expect((await createDashboard(t.admin, 'c')).status).toBe(201)
    expect((await post(t.admin, '/dashboards/a/restore')).body.code).toBe('too-many-dashboards')
    await call(t.admin, 'DELETE', '/dashboards/b')
    expect((await post(t.admin, '/dashboards/a/restore')).status).toBe(200)
  })

  it('deleted ones can be restored for 30 days; when there are too many, or they are too large, the ones that had existed for the shortest time go at once', async () => {
    const t = await newTenant('kept')
    const existed = (id: string, ms: number) => sql(t.tenant, 'UPDATE dashboards SET created_at = ? WHERE tenant = ? AND id = ?', Date.now() - ms, t.tenant, id)
    const make = async (id: string, ms: number) => {
      await createDashboard(t.admin, id)
      await existed(id, ms)
      const res = await call(t.admin, 'DELETE', `/dashboards/${id}`)
      expect(res.status, res.text).toBe(200)
      return Date.parse(res.body.restorableUntil) - Date.now()
    }
    const bin = async () => (await get(t.admin, '/dashboards?deleted=true')).body.items.map((d: { id: string }) => d.id).sort()
    await setCaps(t.tenant, { maxDeletedDashboards: 3 })
    expect(await make('old', 100 * DAY)).toBeGreaterThan(29 * DAY)
    for (const minutes of [1, 2, 3, 4, 5]) expect(await make(`young${minutes}`, minutes * MINUTE)).toBeGreaterThan(29 * DAY)
    // The alarm removes what is over: it was set for now.
    await vi.waitFor(async () => expect(await bin()).toEqual(['old', 'young4', 'young5']), 5_000)
    // The one just deleted can be the one that goes, and its answer says so.
    expect(await make('young0', 1_000)).toBeLessThanOrEqual(0)
    await vi.waitFor(async () => expect(await bin()).toEqual(['old', 'young4', 'young5']), 5_000)
    const purged = await auditOf(t.admin, '&action=dashboard.purge')
    expect(purged.map((e) => e.target.id).sort()).toEqual(['young0', 'young1', 'young2', 'young3'])
    expect(purged[0]).toMatchObject({ by: { kind: 'system' } })

    const one = (await sizes(t.tenant)).old!
    await setCaps(t.tenant, { maxDeletedDashboards: 100, maxTenantBytes: Math.round(one * 2.5) })
    await make('young6', 6 * MINUTE)
    await vi.waitFor(async () => expect(await bin()).toEqual(['old', 'young6']), 5_000)
    expect((await post(t.admin, '/dashboards/old/restore')).status).toBe(200)
  })
})

describe('dashboards in use beside deleted ones', () => {
  it('are never marked for removal, however many there are and however short they existed; the alarm waits for the deleted one', async () => {
    const t = await newTenant('kept')
    for (const id of ['a', 'b', 'c', 'd']) await createDashboard(t.admin, id)
    await sql(t.tenant, "UPDATE dashboards SET created_at = created_at - ? WHERE tenant = ? AND id = 'd'", DAY, t.tenant)
    await setCaps(t.tenant, { maxDeletedDashboards: 1 })
    const until = Date.parse((await call(t.admin, 'DELETE', '/dashboards/d')).body.restorableUntil)
    expect(await sql(t.tenant, 'SELECT id, purge_at FROM dashboards WHERE tenant = ? ORDER BY id', t.tenant)).toEqual([{ id: 'a', purge_at: null }, { id: 'b', purge_at: null }, { id: 'c', purge_at: null }, { id: 'd', purge_at: until }])
    expect(until).toBeGreaterThan(Date.now() + 29 * DAY)
    expect(await runInDurableObject(stubOf(t.tenant), (_i, s) => s.storage.getAlarm())).toBe(until)
  })
})

describe('open proposals', () => {
  const fresh = (id: string, title = 'Proposed') => ({ spec: { ...example('service_red', id), metadata: { ...example('service_red', id).metadata, title } }, message: 'm' })

  it('are limited for each proposer and for the tenant, apart from dashboards: whatever is proposed, dashboards are changed as ever; declining one makes room at once', async () => {
    const t = await newTenant('kept')
    const red = await createDashboard(t.admin, 'red')
    const [one, two] = [await makeKey(t.admin, ['dashboards:write'], { kind: 'agent' }), await makeKey(t.admin, ['dashboards:write'], { kind: 'agent' })]
    await setCaps(t.tenant, { maxOpenProposalsPerKey: 3, maxOpenProposals: 5 })
    const ids: string[] = []
    for (const id of ['n1', 'n2', 'n3']) ids.push((await post(one.key, '/proposals', fresh(id))).body.proposal.id)
    const mine = await post(one.key, '/proposals', fresh('n4'))
    expect(mine.status).toBe(409)
    expect(mine.body).toMatchObject({ code: 'too-many-proposals', per: 'proposer', limit: 3 })
    expect((await call(one.key, 'PATCH', '/dashboards/red', { ops: retitle('x'), baseRevision: red.body.revision })).body).toMatchObject({ code: 'too-many-proposals', per: 'proposer' })
    // The same proposal again is the one there is, not one more.
    expect((await post(one.key, '/proposals', fresh('n3'))).body).toMatchObject({ outcome: 'unchanged', proposal: { id: ids[2] } })
    for (const id of ['n5', 'n6']) expect((await post(two.key, '/proposals', fresh(id))).status).toBe(202)
    expect((await post(two.key, '/proposals', fresh('n7'))).body).toMatchObject({ code: 'too-many-proposals', per: 'tenant', limit: 5 })

    expect((await patch(t.admin, 'red', red.body.revision, 'changed')).status).toBe(200)
    expect((await createDashboard(t.admin, 'blue')).status).toBe(201)
    expect((await post(one.key, `/proposals/${ids[0]}/decline`, { reason: 'not needed' })).status).toBe(200)
    expect((await post(one.key, '/proposals', fresh('n4'))).status).toBe(202)
  })

  it('so are their bytes; an edit counts by what it adds, one by a reviewer not against the proposer', async () => {
    const t = await newTenant('kept')
    const [one, two] = [await makeKey(t.admin, ['dashboards:write'], { kind: 'agent' }), await makeKey(t.admin, ['dashboards:write'], { kind: 'agent' })]
    const first = await post(one.key, '/proposals', fresh('n1'))
    const id: string = first.body.proposal.id
    const [{ bytes }] = await sql<{ bytes: number }>(t.tenant, 'SELECT bytes FROM proposals WHERE tenant = ?', t.tenant) as [{ bytes: number }]
    await setCaps(t.tenant, { maxOpenProposalBytesPerKey: bytes * 2 + 50, maxOpenProposalBytes: bytes * 3 + 150 })
    expect((await post(one.key, '/proposals', fresh('n2'))).status).toBe(202)
    expect((await post(one.key, '/proposals', fresh('n3'))).body).toMatchObject({ code: 'too-many-proposals', per: 'proposer', limitBytes: bytes * 2 + 50 })
    const longer = 'a title that is about seventy characters longer than the one it had before'
    expect((await call(one.key, 'PUT', `/proposals/${id}`, { spec: fresh('n1', longer).spec })).body).toMatchObject({ code: 'too-many-proposals', per: 'proposer' })
    expect((await call(t.admin, 'PUT', `/proposals/${id}`, { spec: fresh('n1', longer).spec })).status).toBe(200)
    expect((await call(one.key, 'PUT', `/proposals/${id}`, { spec: fresh('n1', 'Short').spec })).status).toBe(200) // smaller is always possible
    expect((await post(two.key, '/proposals', fresh('n4'))).status).toBe(202)
    expect((await post(two.key, '/proposals', fresh('n5'))).body).toMatchObject({ code: 'too-many-proposals', per: 'tenant', limitBytes: bytes * 3 + 150 })
  })

  it('that were already open past a new limit stay open, and can be applied, edited and declined', async () => {
    const t = await newTenant('kept')
    const agent = await makeKey(t.admin, ['dashboards:write'], { kind: 'agent' })
    const ids: string[] = []
    for (const id of ['n1', 'n2', 'n3', 'n4']) ids.push((await post(agent.key, '/proposals', fresh(id))).body.proposal.id)
    await setCaps(t.tenant, { maxOpenProposalsPerKey: 1, maxOpenProposals: 2, maxOpenProposalBytesPerKey: 100, maxOpenProposalBytes: 200 })
    expect((await get(t.admin, '/proposals')).body.items).toHaveLength(4)
    expect((await post(t.admin, `/proposals/${ids[0]}/apply`)).status).toBe(200)
    expect((await post(agent.key, `/proposals/${ids[1]}/decline`, { reason: 'r' })).status).toBe(200)
    expect((await call(agent.key, 'PUT', `/proposals/${ids[2]}`, { spec: fresh('n3', 'P').spec })).status).toBe(200)
    expect((await post(agent.key, '/proposals', fresh('n5'))).body.code).toBe('too-many-proposals')
  })
})

describe('closed proposals', () => {
  it('can be read for 30 days, then the alarm removes them; the revision and the audit log go on naming them', async () => {
    const t = await newTenant('kept')
    const red = await createDashboard(t.admin, 'red')
    const writer = await makeKey(t.admin, ['dashboards:write'])
    const ids: string[] = []
    for (const title of ['one', 'two']) ids.push((await post(writer.key, '/dashboards/red/proposals', { message: title, baseRevision: red.body.revision, ops: retitle(title) })).body.proposal.id)
    expect((await post(t.admin, `/proposals/${ids[0]}/apply`)).status).toBe(200)
    expect((await post(t.admin, `/proposals/${ids[1]}/decline`, { reason: 'r' })).status).toBe(200)
    const alarmAt = () => runInDurableObject(stubOf(t.tenant), (_i, s) => s.storage.getAlarm())
    const [{ at }] = await sql<{ at: number }>(t.tenant, 'SELECT MIN(resolved_at) AS at FROM proposals WHERE tenant = ?', t.tenant) as [{ at: number }]
    expect(await alarmAt()).toBe(at + 30 * DAY)

    const later = (id: string, age: number) => sql(t.tenant, 'UPDATE proposals SET resolved_at = ? WHERE tenant = ? AND id = ?', Date.now() - age, t.tenant, id)
    await later(ids[0]!, 30 * DAY)
    await later(ids[1]!, 30 * DAY - HOUR)
    await runInDurableObject(stubOf(t.tenant), (i: Tenant) => i.alarm())
    const gone = await get(t.admin, `/proposals/${ids[0]}`)
    expect(gone.status).toBe(404)
    expect(gone.body.fix).toContain('kept for 30 days')
    expect((await get(t.admin, `/proposals/${ids[1]}`)).body.proposal.status).toBe('declined')
    expect(await alarmAt()).toBeGreaterThan(Date.now() + HOUR - MINUTE)
    expect((await get(t.admin, '/dashboards/red/revisions/2')).body).toMatchObject({ kind: 'apply', proposal: ids[0], proposedBy: { subject: `key:${writer.id}` } })
    expect((await auditOf(t.admin, `&targetId=${ids[0]}`)).map((e) => e.action)).toEqual(['proposal.apply', 'proposal.create'])
  })

  it('go sooner, the ones closed first, when there are more than a number or a size, however they were closed', async () => {
    const t = await newTenant('kept')
    const writer = await makeKey(t.admin, ['dashboards:write'])
    const close = async (id: string, how: 'apply' | 'decline'): Promise<string> => {
      const p = await post(writer.key, '/proposals', { spec: example('service_red', id), message: 'm' })
      const res = await post(t.admin, `/proposals/${p.body.proposal.id}/${how}`, how === 'apply' ? {} : { reason: 'r' })
      expect(res.status, res.text).toBe(200)
      return p.body.proposal.id
    }
    const kept = async () => (await get(t.admin, '/proposals?status=all')).body.items.map((p: { id: string }) => p.id).sort()
    await setCaps(t.tenant, { maxClosedProposals: 2 })
    const ids = [await close('a', 'decline'), await close('b', 'apply'), await close('c', 'decline'), await close('d', 'apply')]
    expect(await kept()).toEqual(ids.slice(2).sort())
    const [{ bytes }] = await sql<{ bytes: number }>(t.tenant, 'SELECT MAX(bytes) AS bytes FROM proposals WHERE tenant = ?', t.tenant) as [{ bytes: number }]
    await setCaps(t.tenant, { maxClosedProposals: 100, maxClosedProposalBytes: Math.round(bytes * 1.5) })
    const last = await close('e', 'decline')
    expect(await kept()).toEqual([last])
    // An open one is never among them.
    const open = await post(writer.key, '/proposals', { spec: example('service_red', 'f'), message: 'm' })
    const one = await close('g', 'decline')
    expect(await kept()).toEqual([one, open.body.proposal.id].sort())
  })

  it('and the audit log says what a proposal was, not its whole content', async () => {
    const t = await newTenant('kept')
    const red = await createDashboard(t.admin, 'red')
    const writer = await makeKey(t.admin, ['dashboards:write'])
    const spec = example('service_red', 'blue')
    const create = (await post(writer.key, '/proposals', { spec, message: 'a new one' })).body.proposal
    const change = (await post(writer.key, '/dashboards/red/proposals', { message: 'a change', baseRevision: red.body.revision, changes: [{ name: 'title', reason: 'clearer', ops: retitle('Clearer') }] })).body
    await call(writer.key, 'PUT', `/proposals/${change.proposal.id}`, { ops: retitle('Clearer still') })
    const [made] = await auditOf(t.admin, `&targetId=${create.id}`)
    expect(made.after).toMatchObject({ kind: 'create', dashboard: 'blue', message: 'a new one', by: { subject: `key:${writer.id}` }, revision: expect.stringMatching(/^[0-9a-f]{32}$/), summary: [expect.stringContaining('+ dashboard blue')] })
    expect(made.after.bytes).toBe(JSON.stringify(spec).length + 'a new one'.length)
    const [edited, proposed] = await auditOf(t.admin, `&targetId=${change.proposal.id}`)
    expect(proposed.after).toMatchObject({ kind: 'patch', changes: [{ name: 'title', reason: 'clearer', ops: 1 }], summary: change.review.summary, revision: change.review.result.revision })
    expect(edited.before.changes).toEqual([{ name: 'title', reason: 'clearer', ops: 1 }])
    expect(edited.after.summary.join()).toContain('Clearer still')
    for (const e of [made, proposed, edited]) expect(JSON.stringify(e).length).toBeLessThan(1_500)
  })
})

describe('what an older release left, and what it would find', () => {
  it('a dashboard with more revisions than are kept now comes down to them with its next change; its size follows whoever writes', async () => {
    const t = await newTenant('kept')
    await createDashboard(t.admin, 'red')
    await edits(t.admin, 'red', 19)
    await setCaps(t.tenant, { maxRevisionsPerDashboard: 6, newestRevisions: 2 })
    expect((await get(t.admin, '/dashboards/red/revisions')).body.items).toHaveLength(20) // reading removes nothing
    await edits(t.admin, 'red', 1)
    expect(await numbers(t.admin, 'red')).toHaveLength(6)
    // The statements with which the release before writes and removes revisions, on this storage.
    await sql(t.tenant, "INSERT INTO revisions (tenant, dashboard, number, revision, spec, bytes, at, by, message, kind, summary, proposal, proposed_by, reverted_to) SELECT tenant, dashboard, 22, 'x', spec, 77, at, by, message, kind, summary, proposal, proposed_by, reverted_to FROM revisions WHERE tenant = ? AND number = 21", t.tenant)
    await sizes(t.tenant)
    await sql(t.tenant, 'DELETE FROM revisions WHERE tenant = ? AND dashboard = ? AND number = 22', t.tenant, 'red')
    await sizes(t.tenant)
  })
})

/** The rows that are read while `work` runs. */
async function rowsRead(t: { tenant: string }, work: () => Promise<unknown>): Promise<number> {
  const cursors: SqlStorageCursor<Record<string, SqlStorageValue>>[] = []
  const undo = await runInDurableObject(stubOf(t.tenant), (_i, s) => {
    const real = s.storage.sql.exec
    s.storage.sql.exec = function (this: SqlStorage, ...a: Parameters<typeof real>) {
      const c = real.apply(s.storage.sql, a)
      cursors.push(c)
      return c
    } as typeof real
    return () => void (s.storage.sql.exec = real)
  })
  await work()
  undo()
  return cursors.reduce((n, c) => n + c.rowsRead, 0)
}
/** The rows one change of dashboard `a` reads, whether it is made or refused. */
async function counted(t: { tenant: string; admin: string }, status = 200): Promise<number> {
  const { revision } = (await get(t.admin, '/dashboards/a')).body
  return rowsRead(t, async () => expect((await patch(t.admin, 'a', revision, `n ${revision}`)).status).toBe(status))
}

describe('the rows a change reads', () => {
  it('in a full tenant are in proportion to its dashboards and to its open proposals, not to the one times the other', async () => {
    const t = await newTenant('kept')
    await createDashboard(t.admin, 'a')
    const [N, now] = [300, Date.now()]
    await sql(t.tenant, `INSERT INTO dashboards (tenant, id, head, revision, title, intent, tags, panel_count, created_at, created_by, updated_at, updated_by)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT ?, 'd' || i, 2, 'r', 't', 'i', '[]', 1, 0, '{}', 0, '{}' FROM n`, N, t.tenant)
    for (const [number, at] of [[1, now - DAY], [2, now]] as const) await sql(t.tenant, "INSERT INTO revisions (tenant, dashboard, number, revision, spec, bytes, at, by, message, kind, summary) SELECT tenant, id, ?, 'r', '{}', 1000, ?, '{}', '', 'patch', '[]' FROM dashboards WHERE tenant = ? AND id <> 'a'", number, at, t.tenant)
    await sql(t.tenant, `INSERT INTO proposals (tenant, id, dashboard, base_revision, base_number, message, changes, status, created_at, by, editors, expires_at, bytes)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT ?, 'p_' || i, 'd' || i, 'r', 1, 'm', '[]', 'open', 0, '{"subject":"key:k"}', '[]', ?, 2 FROM n`, N, t.tenant, now + 30 * DAY)
    await setCaps(t.tenant, { maxTenantBytes: 1000 })
    expect(await counted(t, 409)).toBeLessThan(12 * N) // all of it has to stay, so every dashboard was looked at
  })

  it('do not grow with the revisions and the closed proposals there are', async () => {
    const t = await newTenant('kept')
    for (const id of ['a', 'b', 'c']) await createDashboard(t.admin, id)
    const few = await counted(t)
    await sql(t.tenant, `INSERT INTO revisions (tenant, dashboard, number, revision, spec, bytes, at, by, message, kind, summary)
      WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i + 1 FROM n WHERE i < 599) SELECT ?, 'b', i, 'r', '{}', 2, i, '{}', '', 'patch', '[]' FROM n`, t.tenant)
    await sql(t.tenant, `INSERT INTO proposals (tenant, id, dashboard, base_revision, base_number, message, changes, status, created_at, by, editors, expires_at, resolved_at, bytes)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500) SELECT ?, 'p_' || i, 'b', 'r', 1, 'm', '[]', 'declined', i, '{"subject":"key:k"}', '[]', 0, ?, 2 FROM n`, t.tenant, Date.now())
    const many = await counted(t)
    expect(many - few, `${few} with few, ${many} with 500 more revisions and 500 closed proposals`).toBeLessThanOrEqual(2)
    expect(few).toBeLessThan(60)
  })

  it('when many deleted dashboards go at once are in proportion to them, not to them times the proposals there are', async () => {
    const t = await newTenant('kept')
    await createDashboard(t.admin, 'a')
    const [N, now] = [300, Date.now()]
    await sql(t.tenant, `INSERT INTO dashboards (tenant, id, head, revision, title, intent, tags, panel_count, created_at, created_by, updated_at, updated_by, deleted_at, purge_at)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT ?, 'd' || i, 1, 'r', 't', 'i', '[]', 1, 0, '{}', 0, '{}', 1, 2 FROM n`, N, t.tenant)
    await sql(t.tenant, `INSERT INTO proposals (tenant, id, dashboard, base_revision, base_number, message, changes, status, created_at, by, editors, expires_at, resolved_at, bytes)
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?) SELECT ?, 'p_' || i, 'a', 'r', 1, 'm', '[]', iif(i % 2, 'open', 'declined'), 0, '{"subject":"key:k"}', '[]', ?, ?, 2 FROM n`, N, t.tenant, now + 30 * DAY, now)
    const read = await rowsRead(t, () => runInDurableObject(stubOf(t.tenant), (i: Tenant) => i.alarm()))
    expect((await sql<{ n: number }>(t.tenant, 'SELECT COUNT(*) AS n FROM dashboards WHERE tenant = ?', t.tenant))[0]!.n).toBe(1)
    expect((await sql<{ n: number }>(t.tenant, 'SELECT COUNT(*) AS n FROM proposals WHERE tenant = ?', t.tenant))[0]!.n).toBe(N)
    expect(read).toBeLessThan(12 * N)
  })
})
